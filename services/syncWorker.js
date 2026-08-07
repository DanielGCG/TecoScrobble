const { Scrobble, Track, getValidLastFmUsers } = require('../config/db');
const lastfm = require('./lastfm');
const { Op } = require('sequelize');

class SyncWorker {
    constructor() {
        this.isRunning = false;
        this.intervalMs = 30 * 1000; // 30 segundos
    }

    start() {
        if (this.isRunning) return;
        this.isRunning = true;
        console.log('[SyncWorker] Iniciado.');
        this.loop();
    }

    async loop() {
        while (this.isRunning) {
            try {
                await this.syncAllUsers();
            } catch (e) {
                console.error('[SyncWorker] Erro no ciclo de sync:', e.message);
            }
            await new Promise(r => setTimeout(r, this.intervalMs));
        }
    }

    async syncAllUsers() {
        const users = await getValidLastFmUsers();
        if (!users || users.length === 0) return;

        for (const user of users) {
            try {
                await this.syncUser(user);
            } catch (e) {
                console.error(`[SyncWorker] Falha ao sincronizar ${user}:`, e.message);
            }
        }
    }

    async syncUser(user) {
        // --- 1. FORWARD SYNC (Scrobbles Novos) ---
        const lastScrobble = await Scrobble.findOne({ where: { user }, order: [['uts', 'DESC']] });
        const lastSyncUts = lastScrobble ? lastScrobble.uts : 0;

        const recentTracks = await lastfm.getRecentTracks(user, 50);
        if (recentTracks && recentTracks.length > 0) {
            const newRecords = recentTracks
                .filter(t => t.date?.uts && parseInt(t.date.uts) > lastSyncUts)
                .map(t => ({
                    uts: parseInt(t.date.uts),
                    user,
                    artist: t.artist?.name || t.artist?.['#text'],
                    track: t.name,
                    album: t.album?.['#text'] || null,
                    date_str: new Date(parseInt(t.date.uts) * 1000).toISOString().split('T')[0]
                }));
            await this._processAndInsert(user, newRecords, "Forward");
        }

        // --- 2. BACKWARD SYNC (Histórico Antigo) ---
        // Se a conta for nova no banco, o Forward Sync acima já servirá de âncora para o próximo ciclo!
        const oldestScrobble = await Scrobble.findOne({ where: { user }, order: [['uts', 'ASC']] });
        if (oldestScrobble) {
            const oldestSyncUts = oldestScrobble.uts;
            const historicalTracks = await lastfm.getRecentTracks(user, 200, oldestSyncUts - 1);
            
            if (historicalTracks && historicalTracks.length > 0) {
                const historicalRecords = historicalTracks
                    .filter(t => t.date?.uts)
                    .map(t => ({
                        uts: parseInt(t.date.uts),
                        user,
                        artist: t.artist?.name || t.artist?.['#text'],
                        track: t.name,
                        album: t.album?.['#text'] || null,
                        date_str: new Date(parseInt(t.date.uts) * 1000).toISOString().split('T')[0]
                    }));
                await this._processAndInsert(user, historicalRecords, "Historical");
            }
        }
    }

    async _processAndInsert(user, records, type) {
        if (!records || records.length === 0) return;

        const scrobblesToInsert = [];
        for (const record of records) {
            const track = await lastfm.resolveTrackInfo(record.artist, record.track);
            if (track) {
                scrobblesToInsert.push({
                    uts: record.uts,
                    user: record.user,
                    trackId: track.id,
                    date_str: record.date_str
                });
            }
            await lastfm.resolveArtistImage(record.artist);
        }

        if (scrobblesToInsert.length > 0) {
            await Scrobble.bulkCreate(scrobblesToInsert, { ignoreDuplicates: true });
            console.log(`[SyncWorker] ${user}: ${scrobblesToInsert.length} scrobbles salvos (${type}).`);
        }
    }
}

module.exports = new SyncWorker();
