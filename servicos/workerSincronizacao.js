const { Op, fn, col } = require('sequelize');
const { Scrobble, SyncState, listarUsuariosListenBrainz, limparScrobblesOrfaos } = require('../config/banco');
const listenbrainz = require('./listenbrainz');
const WorkerBase = require('./workerBase');

const INTERVALO_OCIOSO_MS = 30 * 1000;
const INTERVALO_ATIVO_MS = 250;
const REVALIDACAO_INVALIDOS_MS = 60 * 60 * 1000;
const TAMANHO_LOTE = 1000;

class WorkerSincronizacao extends WorkerBase {
    constructor() {
        super('WorkerSincronizacao');
        this._ultimaDescoberta = 0;
        this._assinatura = null;
        this._proximoForward = new Map();
        this._historicoPendente = false;
    }

    temHistoricoPendente() { return this.podeExecutar() && this._historicoPendente; }

    async executar() {
        while (await this.aguardarSePausado()) {
            let ativo = false;
            try {
                await this.descobrirUsuarios();
                if (this.podeExecutar() && await this.sincronizarNovos()) ativo = true;
                if (this.podeExecutar() && await this.sincronizarHistorico()) ativo = true;
            } catch (erro) {
                if (!listenbrainz.ehErroCancelamento(erro) && this.emExecucao) {
                    console.error('[Sync] Erro:', erro.message);
                }
            }
            if (this.podeExecutar()) await this.aguardar(ativo ? INTERVALO_ATIVO_MS : INTERVALO_OCIOSO_MS);
        }
    }

    async descobrirUsuarios() {
        if (Date.now() - this._ultimaDescoberta < INTERVALO_OCIOSO_MS) return;
        this._ultimaDescoberta = Date.now();

        const usuarios = await listarUsuariosListenBrainz({ forcarAtualizacao: true });
        const assinatura = usuarios.join(',');
        if (assinatura === this._assinatura) return;
        this._assinatura = assinatura;

        await limparScrobblesOrfaos(usuarios);
        if (!usuarios.length) return;

        const existentes = new Set((await SyncState.findAll({ attributes: ['user'], raw: true })).map(s => s.user));
        for (const user of usuarios.filter(u => !existentes.has(u))) {
            const lim = await Scrobble.findOne({
                attributes: [[fn('MAX', col('uts')), 'max'], [fn('MIN', col('uts')), 'min']],
                where: { user },
                raw: true
            });
            await SyncState.findOrCreate({
                where: { user },
                defaults: { user, is_valid: null, newest_uts: lim?.max ? +lim.max : null, oldest_uts: lim?.min ? +lim.min : null, historical_done: false }
            });
        }
    }

    async sincronizarNovos() {
        const revalidarAntes = new Date(Date.now() - REVALIDACAO_INVALIDOS_MS);
        const estados = await SyncState.findAll({
            where: { [Op.or]: [{ is_valid: true }, { is_valid: null }, { is_valid: false, validated_at: { [Op.lt]: revalidarAntes } }] },
            order: [['newest_uts', 'ASC'], ['last_synced_at', 'ASC']]
        });

        let mais = false;
        const agoraMs = Date.now();
        for (const estado of estados) {
            if (!this.podeExecutar()) return true;
            const user = estado.user;
            const newest = estado.newest_uts ? +estado.newest_uts : 0;
            if (newest > 0 && agoraMs < (this._proximoForward.get(user) || 0)) continue;

            try {
                const opcoes = newest > 0 ? { count: TAMANHO_LOTE, minTs: newest } : { count: TAMANHO_LOTE };
                const { listens, oldestListenTs, latestListenTs } = await listenbrainz.buscarListens(user, opcoes);
                const agora = new Date();
                const upd = { is_valid: true, validated_at: estado.is_valid ? estado.validated_at : agora, last_synced_at: agora, last_error: null };
                if (oldestListenTs) upd.account_oldest_uts = oldestListenTs;

                let temMais = false;
                if (listens.length) {
                    const { inserted } = await listenbrainz.ingerirListens(user, listens);
                    const { minTs, maxTs } = limitesTs(listens);
                    if (maxTs > newest) upd.newest_uts = maxTs;
                    if (newest === 0) {
                        upd.oldest_uts = minTs;
                        upd.historical_done = oldestListenTs ? minTs <= oldestListenTs : listens.length < TAMANHO_LOTE;
                        if (!upd.historical_done) { mais = true; this._historicoPendente = true; }
                    } else if (latestListenTs && maxTs < latestListenTs) {
                        temMais = true;
                        mais = true;
                    }
                    if (inserted) console.log(`[Sync] ${user}: +${inserted} listens.`);
                } else if (newest === 0) {
                    upd.historical_done = true;
                }

                this._proximoForward.set(user, temMais ? 0 : Date.now() + INTERVALO_OCIOSO_MS);
                await estado.update(upd);
            } catch (erro) {
                if (listenbrainz.ehErroCancelamento(erro) || !this.emExecucao) return true;
                const naoEncontrado = erro.response?.status === 404;
                if (!naoEncontrado) console.error(`[Sync] Erro (${user}):`, erro.message);
                await estado.update(naoEncontrado
                    ? { is_valid: false, validated_at: new Date(), last_error: 'Usuário não encontrado no ListenBrainz' }
                    : { last_error: String(erro.message).slice(0, 255) }).catch(() => {});
            }
        }
        return mais;
    }

    async sincronizarHistorico() {
        const pendentes = await SyncState.findAll({
            where: { is_valid: true, historical_done: false, oldest_uts: { [Op.not]: null } },
            order: [['last_synced_at', 'ASC']]
        });
        this._historicoPendente = pendentes.length > 0;
        let ainda = false;

        for (const estado of pendentes) {
            if (!this.podeExecutar()) return true;
            const user = estado.user;
            let oldest = +estado.oldest_uts;
            let accountOldest = estado.account_oldest_uts ? +estado.account_oldest_uts : null;

            if (accountOldest && oldest <= accountOldest) {
                await estado.update({ historical_done: true, last_synced_at: new Date(), last_error: null });
                continue;
            }

            try {
                const { listens, oldestListenTs } = await listenbrainz.buscarListens(user, { count: TAMANHO_LOTE, maxTs: oldest });
                if (oldestListenTs) accountOldest = oldestListenTs;

                let concluido = true;
                if (listens.length) {
                    const { inserted } = await listenbrainz.ingerirListens(user, listens);
                    const { minTs } = limitesTs(listens);
                    const avancou = minTs > 0 && minTs < oldest;
                    if (avancou) oldest = minTs;
                    concluido = !avancou || (accountOldest ? oldest <= accountOldest : listens.length < TAMANHO_LOTE);
                    if (inserted) console.log(`[Sync] ${user}: +${inserted} históricos.`);
                }
                if (!concluido) ainda = true;
                await estado.update({ oldest_uts: oldest, account_oldest_uts: accountOldest, historical_done: concluido, last_synced_at: new Date(), last_error: null });
            } catch (erro) {
                if (listenbrainz.ehErroCancelamento(erro) || !this.emExecucao) return true;
                ainda = true;
                console.error(`[Sync] Erro histórico (${user}):`, erro.message);
                await estado.update({ last_error: String(erro.message).slice(0, 255) }).catch(() => {});
            }
        }
        this._historicoPendente = ainda;
        return ainda;
    }

    async obterResumo() {
        const usuarios = await SyncState.findAll({
            attributes: ['user', 'is_valid', 'historical_done', 'oldest_uts', 'newest_uts', 'last_synced_at', 'last_error'],
            order: [['user', 'ASC']],
            raw: true
        });
        return { ...this.obterEstado(), historicoPendente: this._historicoPendente, usuarios };
    }
}

function limitesTs(listens) {
    let minTs = Infinity, maxTs = 0;
    for (const l of listens) {
        const ts = parseInt(l.listened_at, 10);
        if (ts) { if (ts < minTs) minTs = ts; if (ts > maxTs) maxTs = ts; }
    }
    return { minTs: minTs === Infinity ? 0 : minTs, maxTs };
}

module.exports = new WorkerSincronizacao();
