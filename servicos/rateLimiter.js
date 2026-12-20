const axios = require('axios');

const erroCancelamento = () => Object.assign(new Error('Operação cancelada'), { name: 'AbortError' });
const ehErroCancelamento = (e) => e?.name === 'AbortError' || e?.code === 'ERR_CANCELED' || axios.isCancel(e);

function aguardar(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(erroCancelamento());
        if (ms <= 0) return resolve();
        const abortar = () => { clearTimeout(t); reject(erroCancelamento()); };
        const t = setTimeout(() => { signal?.removeEventListener('abort', abortar); resolve(); }, ms);
        signal?.addEventListener('abort', abortar, { once: true });
    });
}

const normalizarChave = (v, max = 191) =>
    String(v || '').trim().slice(0, max).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');

function extrairAno(v) {
    const m = v != null && String(v).match(/\b(1[89]\d{2}|20\d{2})\b/);
    const ano = m ? parseInt(m[1], 10) : 0;
    return ano >= 1850 && ano <= new Date().getFullYear() + 2 ? ano : null;
}

function extrairGenero(tags) {
    if (!Array.isArray(tags) || !tags.length) return null;
    const ordenadas = tags.filter(t => t && (t.tag || t.name)).sort((a, b) => (b.count || 0) - (a.count || 0));
    const escolhido = ordenadas.find(t => t.genre_mbid) || ordenadas[0];
    return escolhido ? String(escolhido.tag || escolhido.name).trim().slice(0, 64) : null;
}

function criarLimitador({ concorrencia = 1, maxPorJanela = 0, janelaMs = 0, intervaloMinMs = 0 } = {}) {
    const filaAlta = [];
    const filaNormal = [];
    const janela = [];
    let ativas = 0;
    let proximoEm = 0;
    let timer = null;
    let ctrl = new AbortController();

    const agendar = (ms) => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { timer = null; processar(); }, Math.max(1, ms));
    };

    function processar() {
        while (ativas < concorrencia && (filaAlta.length || filaNormal.length)) {
            const agora = Date.now();
            while (janelaMs && janela.length && agora - janela[0] >= janelaMs) janela.shift();

            if (agora < proximoEm) return agendar(proximoEm - agora);
            if (maxPorJanela && janela.length >= maxPorJanela) return agendar(janela[0] + janelaMs - agora + 15);

            const item = filaAlta.length ? filaAlta.shift() : filaNormal.shift();
            if (item.signal.aborted) { item.reject(erroCancelamento()); continue; }

            ativas += 1;
            if (maxPorJanela) janela.push(agora);
            if (intervaloMinMs) proximoEm = Math.max(proximoEm, agora + intervaloMinMs);

            Promise.resolve()
                .then(() => { if (item.signal.aborted) throw erroCancelamento(); return item.fn(item.signal); })
                .then(item.resolve, item.reject)
                .finally(() => { ativas -= 1; processar(); });
        }
    }

    return {
        obterSignal: () => ctrl.signal,
        pausarPor(ms) {
            if (ms > 0) proximoEm = Math.max(proximoEm, Date.now() + ms);
            if (timer) agendar(proximoEm - Date.now());
        },
        enfileirar(fn, prioridade = 'normal') {
            return new Promise((resolve, reject) => {
                (prioridade === 'alta' ? filaAlta : filaNormal).push({ fn, resolve, reject, signal: ctrl.signal });
                processar();
            });
        },
        cancelarPendentes() {
            if (timer) { clearTimeout(timer); timer = null; }
            ctrl.abort();
            ctrl = new AbortController();
            const err = erroCancelamento();
            while (filaAlta.length) filaAlta.shift().reject(err);
            while (filaNormal.length) filaNormal.shift().reject(err);
        }
    };
}

async function comRetry(limitador, fn, { prioridade = 'normal', tentativas = 3, atrasoBaseMs = 1500, aoErro } = {}) {
    for (let i = 0; i < tentativas; i++) {
        try {
            return await limitador.enfileirar(fn, prioridade);
        } catch (erro) {
            if (ehErroCancelamento(erro)) throw erro;
            const status = erro.response?.status;
            const retryable = Boolean(aoErro?.(erro, status)) || status === 429 || status >= 500 || !erro.response;
            if (i < tentativas - 1 && retryable) {
                await aguardar((i + 1) * atrasoBaseMs, limitador.obterSignal());
                continue;
            }
            throw erro;
        }
    }
}

module.exports = { criarLimitador, comRetry, ehErroCancelamento, normalizarChave, extrairAno, extrairGenero };
