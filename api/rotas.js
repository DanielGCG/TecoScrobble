const express = require('express');
const { exigirAutenticacao } = require('../middlewares/autenticacao');
const estatisticas = require('../servicos/estatisticas');
const workerSincronizacao = require('../servicos/workerSincronizacao');
const workerEnriquecimento = require('../servicos/workerEnriquecimento');

const router = express.Router();

router.get('/data', async (req, res) => {
    try {
        const dados = await estatisticas.obterDadosPainel(req.query);
        res.json(dados);
    } catch (erro) {
        console.error('[API /data]', erro);
        res.status(500).json({ error: 'Failed to fetch dashboard data' });
    }
});

router.get('/top5', exigirAutenticacao, async (req, res) => {
    try {
        const dados = await estatisticas.obterTop5();
        res.json(dados);
    } catch (erro) {
        console.error('[API /top5]', erro);
        res.status(500).json({ error: 'Failed to fetch top5 data' });
    }
});

router.get('/widget/:user', exigirAutenticacao, async (req, res) => {
    try {
        const dados = await estatisticas.obterDadosWidget(req.params.user);
        res.json(dados);
    } catch (erro) {
        console.error('[API /widget]', erro);
        res.status(500).json({ error: 'Erro ao buscar os dados do widget.' });
    }
});

router.get('/workers/status', exigirAutenticacao, async (req, res) => {
    try {
        const [sincronizacao, enriquecimento] = await Promise.all([
            workerSincronizacao.obterResumo(),
            workerEnriquecimento.obterResumo()
        ]);
        res.json({ sincronizacao, enriquecimento });
    } catch (erro) {
        console.error('[API /workers/status]', erro);
        res.status(500).json({ error: 'Erro ao obter status dos workers.' });
    }
});

router.post('/workers/pausar', exigirAutenticacao, (req, res) => {
    const alvos = selecionarWorkers(req.body?.worker || req.query?.worker);
    for (const w of alvos) w.pausar();
    res.json({
        sincronizacao: workerSincronizacao.obterEstado(),
        enriquecimento: workerEnriquecimento.obterEstado()
    });
});

router.post('/workers/retomar', exigirAutenticacao, (req, res) => {
    const alvos = selecionarWorkers(req.body?.worker || req.query?.worker);
    for (const w of alvos) w.retomar();
    res.json({
        sincronizacao: workerSincronizacao.obterEstado(),
        enriquecimento: workerEnriquecimento.obterEstado()
    });
});

function selecionarWorkers(alvo = 'all') {
    if (alvo === 'sync' || alvo === 'sincronizacao') return [workerSincronizacao];
    if (alvo === 'enriquecimento' || alvo === 'enrich') return [workerEnriquecimento];
    return [workerSincronizacao, workerEnriquecimento];
}

module.exports = router;
