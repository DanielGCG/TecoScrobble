const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
require('dotenv').config();
const { syncDb } = require('./config/db');
const apiRoutes = require('./api/routes');
const syncWorker = require('./services/syncWorker');

const app = express();
const PORT = process.env.PORT || 4001;

app.use(cors({
    origin: true,
    credentials: true
}));

app.use(express.json());
app.use(cookieParser());
app.use(express.static('public'));

app.use('/api', apiRoutes);

app.get('/health', (req, res) => res.send('TecoScrobble is running.'));

syncDb().then(() => {
    app.listen(PORT, () => {
        console.log(`[Server] TecoScrobble rodando na porta ${PORT}`);
        
        // Inicia o worker de sincronização invisível no background
        syncWorker.start();
    });
});
