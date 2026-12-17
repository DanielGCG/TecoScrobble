const express = require('express');
const { exigirAutenticacao } = require('../middlewares/autenticacao');
const estatisticas = require('../servicos/estatisticas');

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

module.exports = router;
