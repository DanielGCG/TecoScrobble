const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
require('dotenv').config();

const { conectarBancos, sequelize, sequelizeBoteco } = require('./config/banco');
const rotasApi = require('./api/rotas');
const listenbrainz = require('./servicos/listenbrainz');
const musicbrainz = require('./servicos/musicbrainz');
const deezer = require('./servicos/deezer');
const workerSincronizacao = require('./servicos/workerSincronizacao');
const workerEnriquecimento = require('./servicos/workerEnriquecimento');

const app = express();
const PORT = process.env.PORT || 4001;

app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(cookieParser());
app.use(express.static('public'));

app.use('/api', rotasApi);
app.get('/health', (req, res) => res.send('BotecoScrobble is running.'));

iniciarServidor();

async function iniciarServidor() {
    await conectarBancos();

    const servidor = app.listen(PORT, () => {
        console.log(`[Server] BotecoScrobble rodando na porta ${PORT}`);
        workerSincronizacao.iniciar();
        workerEnriquecimento.iniciar();
    });

    configurarEncerramento(servidor);
}

function configurarEncerramento(servidor) {
    let encerrando = false;

    const encerrar = async (sinal) => {
        if (encerrando) return;
        encerrando = true;
        console.log(`[Server] Recebido ${sinal}. Encerrando com segurança...`);

        const timeoutSeguranca = setTimeout(() => {
            console.warn('[Server] Tempo limite de encerramento atingido. Forçando saída.');
            process.exit(1);
        }, 8000);
        timeoutSeguranca.unref();

        listenbrainz.cancelarRequisicoesPendentes();
        musicbrainz.cancelarRequisicoesPendentes();
        deezer.cancelarRequisicoesPendentes();

        await Promise.all([
            workerSincronizacao.parar(),
            workerEnriquecimento.parar()
        ]);

        servidor.close(async () => {
            await Promise.allSettled([sequelize.close(), sequelizeBoteco.close()]);
            process.exit(0);
        });
        if (typeof servidor.closeAllConnections === 'function') {
            servidor.closeAllConnections();
        }
    };

    process.on('SIGINT', () => encerrar('SIGINT'));
    process.on('SIGTERM', () => encerrar('SIGTERM'));
}
