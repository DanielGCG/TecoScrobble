const { Op } = require('sequelize');
const { UserSession, User } = require('../config/banco');

async function exigirAutenticacao(req, res, next) {
    try {
        if (validarTokenServidor(req)) {
            return next();
        }

        const resultado = await validarCookieSessao(req.cookies?.session);
        if (resultado.erro) {
            return res.status(resultado.status).json({ error: resultado.erro });
        }

        req.user = resultado.usuario;
        next();
    } catch (erro) {
        console.error('[Auth] Erro na autenticação:', erro);
        return res.status(500).json({ error: 'Erro interno na autenticação.' });
    }
}

function validarTokenServidor(req) {
    const token = req.query.token || req.headers.authorization;
    const tokenEsperado = process.env.WIDGET_TOKEN;
    if (!token || !tokenEsperado) return false;
    return token === tokenEsperado || token === `Bearer ${tokenEsperado}`;
}

async function validarCookieSessao(valorCookie) {
    if (!valorCookie) {
        return { status: 401, erro: 'Acesso negado: Sessão não encontrada.' };
    }

    const sessao = await UserSession.findOne({
        where: { cookie: valorCookie, expiresat: { [Op.gt]: new Date() } },
        include: [{ model: User }]
    });

    if (!sessao || !sessao.User) {
        return { status: 401, erro: 'Acesso negado: Sessão inválida ou expirada.' };
    }

    if (sessao.User.roleId > 20) {
        return { status: 403, erro: 'Acesso negado: Cargo insuficiente.' };
    }

    return { usuario: sessao.User };
}

module.exports = { exigirAutenticacao };
