const { Op, fn, col } = require('sequelize');
const { Scrobble, SyncState, listarUsuariosListenBrainz, limparScrobblesOrfaos } = require('../config/banco');
const listenbrainz = require('./listenbrainz');
const WorkerBase = require('./workerBase');

const INTERVALO_DESCOBERTA_MS = 30 * 1000;
const INTERVALO_OCIOSO_MS = 30 * 1000;
const INTERVALO_ATIVO_MS = 2 * 1000;
const REVALIDACAO_INVALIDOS_MS = 60 * 60 * 1000;
const TAMANHO_LOTE = 200;

class WorkerSincronizacao extends WorkerBase {
    constructor() {
        super('WorkerSincronizacao');
        this._ultimaDescobertaEm = 0;
        this._assinaturaUsuarios = null;
    }

    async executar() {
        while (this.emExecucao) {
            let possuiPendencias = false;
            try {
                await this.descobrirUsuariosSeNecessario();
                if (!this.emExecucao) break;

                if (await this.sincronizarNovosListens()) possuiPendencias = true;
                if (!this.emExecucao) break;

                if (await this.sincronizarHistorico()) possuiPendencias = true;
            } catch (erro) {
                console.error('[WorkerSincronizacao] Erro no ciclo:', erro.message);
            }

            if (!this.emExecucao) break;
            await this.aguardar(possuiPendencias ? INTERVALO_ATIVO_MS : INTERVALO_OCIOSO_MS);
        }
    }

    async descobrirUsuariosSeNecessario() {
        if (Date.now() - this._ultimaDescobertaEm < INTERVALO_DESCOBERTA_MS) return;
        this._ultimaDescobertaEm = Date.now();

        const usuariosBoteco = await listarUsuariosListenBrainz({ forcarAtualizacao: true });
        const assinatura = usuariosBoteco.join(',');
        if (assinatura === this._assinaturaUsuarios) return;
        this._assinaturaUsuarios = assinatura;

        await limparScrobblesOrfaos(usuariosBoteco);
        if (!usuariosBoteco.length) return;

        const existentes = await SyncState.findAll({ attributes: ['user'], raw: true });
        const conjuntoExistentes = new Set(existentes.map(s => s.user));
        const novosUsuarios = usuariosBoteco.filter(u => !conjuntoExistentes.has(u));

        for (const usuario of novosUsuarios) {
            const limites = await Scrobble.findOne({
                attributes: [
                    [fn('MAX', col('uts')), 'maisRecente'],
                    [fn('MIN', col('uts')), 'maisAntigo']
                ],
                where: { user: usuario },
                raw: true
            });

            await SyncState.findOrCreate({
                where: { user: usuario },
                defaults: {
                    user: usuario,
                    is_valid: null,
                    newest_uts: limites?.maisRecente ? parseInt(limites.maisRecente, 10) : null,
                    oldest_uts: limites?.maisAntigo ? parseInt(limites.maisAntigo, 10) : null,
                    historical_done: false
                }
            });
        }

        if (novosUsuarios.length > 0) {
            console.log(`[WorkerSincronizacao] ${novosUsuarios.length} novo(s) usuário(s): ${novosUsuarios.join(', ')}`);
        }
    }

    async sincronizarNovosListens() {
        const revalidarAntesDe = new Date(Date.now() - REVALIDACAO_INVALIDOS_MS);
        const estados = await SyncState.findAll({
            where: {
                [Op.or]: [
                    { is_valid: true },
                    { is_valid: null },
                    { is_valid: false, validated_at: { [Op.lt]: revalidarAntesDe } }
                ]
            },
            order: [['newest_uts', 'ASC'], ['last_synced_at', 'ASC']]
        });

        let possuiMais = false;

        for (const estado of estados) {
            if (!this.emExecucao) return true;
            const usuario = estado.user;
            const newestUts = estado.newest_uts ? parseInt(estado.newest_uts, 10) : 0;

            try {
                const opcoes = newestUts > 0 ? { count: TAMANHO_LOTE, minTs: newestUts } : { count: TAMANHO_LOTE };
                const { listens, oldestListenTs, latestListenTs } = await listenbrainz.buscarListens(usuario, opcoes);

                const agora = new Date();
                const atualizacao = {
                    is_valid: true,
                    validated_at: estado.is_valid ? estado.validated_at : agora,
                    last_synced_at: agora,
                    last_error: null
                };
                if (oldestListenTs) atualizacao.account_oldest_uts = oldestListenTs;

                if (listens.length > 0) {
                    const { inserted } = await listenbrainz.ingerirListens(usuario, listens);
                    const { minTs, maxTs } = obterLimitesTimestamps(listens);

                    if (maxTs > newestUts) atualizacao.newest_uts = maxTs;

                    if (newestUts === 0) {
                        const concluido = oldestListenTs ? minTs <= oldestListenTs : listens.length < TAMANHO_LOTE;
                        atualizacao.oldest_uts = minTs;
                        atualizacao.historical_done = concluido;
                        if (!concluido) possuiMais = true;
                        console.log(`[WorkerSincronizacao] ${usuario}: +${inserted} iniciais (oldest=${minTs} -> meta=${oldestListenTs || '?'} | done=${concluido}).`);
                    } else {
                        if (latestListenTs && maxTs < latestListenTs) possuiMais = true;
                        if (inserted > 0) console.log(`[WorkerSincronizacao] ${usuario}: +${inserted} novos (newest=${maxTs}).`);
                    }
                } else if (newestUts === 0) {
                    atualizacao.historical_done = true;
                }

                await estado.update(atualizacao);
            } catch (erro) {
                if (erro.response?.status === 404) {
                    await estado.update({
                        is_valid: false,
                        validated_at: new Date(),
                        last_error: 'Usuário não encontrado no ListenBrainz'
                    });
                    console.warn(`[WorkerSincronizacao] Usuário inválido ignorado: ${usuario} (404).`);
                } else {
                    console.error(`[WorkerSincronizacao] Erro em novos listens (${usuario}):`, erro.message);
                    await estado.update({ last_error: String(erro.message).slice(0, 255) }).catch(() => {});
                }
            }
        }

        return possuiMais;
    }

    async sincronizarHistorico() {
        const pendentes = await SyncState.findAll({
            where: { is_valid: true, historical_done: false, oldest_uts: { [Op.not]: null } },
            order: [['last_synced_at', 'ASC']]
        });

        let aindaPendente = false;

        for (const estado of pendentes) {
            if (!this.emExecucao) return true;
            const usuario = estado.user;
            let oldestUts = parseInt(estado.oldest_uts, 10);
            let accountOldest = estado.account_oldest_uts ? parseInt(estado.account_oldest_uts, 10) : null;

            if (accountOldest && oldestUts <= accountOldest) {
                await estado.update({ historical_done: true, last_synced_at: new Date(), last_error: null });
                console.log(`[WorkerSincronizacao] ${usuario}: histórico completo!`);
                continue;
            }

            try {
                const { listens, oldestListenTs } = await listenbrainz.buscarListens(usuario, {
                    count: TAMANHO_LOTE,
                    maxTs: oldestUts
                });
                if (oldestListenTs) accountOldest = oldestListenTs;

                if (listens.length > 0) {
                    const { inserted } = await listenbrainz.ingerirListens(usuario, listens);
                    const { minTs } = obterLimitesTimestamps(listens);
                    if (minTs > 0 && minTs < oldestUts) oldestUts = minTs;

                    const concluido = accountOldest ? oldestUts <= accountOldest : listens.length < TAMANHO_LOTE;
                    if (!concluido) aindaPendente = true;

                    await estado.update({
                        oldest_uts: oldestUts,
                        account_oldest_uts: accountOldest,
                        historical_done: concluido,
                        last_synced_at: new Date(),
                        last_error: null
                    });
                    console.log(`[WorkerSincronizacao] ${usuario}: +${inserted} históricos (oldest=${oldestUts} -> meta=${accountOldest || '?'} | done=${concluido}).`);
                } else {
                    const concluido = !accountOldest || oldestUts <= accountOldest;
                    if (concluido) {
                        await estado.update({
                            account_oldest_uts: accountOldest,
                            historical_done: true,
                            last_synced_at: new Date(),
                            last_error: null
                        });
                        console.log(`[WorkerSincronizacao] ${usuario}: histórico completo!`);
                    } else {
                        aindaPendente = true;
                        console.warn(`[WorkerSincronizacao] ${usuario}: lote vazio antes da meta (${oldestUts} > ${accountOldest}).`);
                    }
                }
            } catch (erro) {
                aindaPendente = true;
                console.error(`[WorkerSincronizacao] Erro no histórico (${usuario}, retomará de ${oldestUts}):`, erro.message);
                await estado.update({ last_error: String(erro.message).slice(0, 255) }).catch(() => {});
            }
        }

        return aindaPendente;
    }
}

// Helper interno

function obterLimitesTimestamps(listens) {
    let minTs = Infinity;
    let maxTs = 0;
    for (const l of listens) {
        const ts = parseInt(l.listened_at, 10);
        if (!ts) continue;
        if (ts < minTs) minTs = ts;
        if (ts > maxTs) maxTs = ts;
    }
    return { minTs: minTs === Infinity ? 0 : minTs, maxTs };
}

module.exports = new WorkerSincronizacao();
