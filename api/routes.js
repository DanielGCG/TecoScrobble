const express = require('express');
const { Scrobble, sequelize, getValidLastFmUsers, UserSession, User, Artist } = require('../config/db');
const { Op } = require('sequelize');
const lastfm = require('../services/lastfm');
const router = express.Router();

const requireAuth = async (req, res, next) => {
    try {
        // 1. Server-to-Server Auth (via Token)
        const token = req.query.token || req.headers.authorization;
        const expectedToken = process.env.WIDGET_TOKEN;
        if (token && (token === expectedToken || token === `Bearer ${expectedToken}`)) {
            return next();
        }

        // 2. Client Auth (via Cookie)
        const cookieValue = req.cookies?.session;
        if (!cookieValue) {
            return res.status(401).json({ error: 'Acesso negado: Sessão não encontrada.' });
        }

        const session = await UserSession.findOne({
            where: { cookie: cookieValue, expiresat: { [Op.gt]: new Date() } },
            include: [{ model: User }]
        });

        if (!session || !session.User) {
            return res.status(401).json({ error: 'Acesso negado: Sessão inválida ou expirada.' });
        }

        if (session.User.roleId > 20) {
            return res.status(403).json({ error: 'Acesso negado: Cargo insuficiente.' });
        }

        req.user = session.User;
        next();
    } catch (e) {
        console.error('Auth Error:', e);
        return res.status(500).json({ error: 'Erro interno na autenticação.' });
    }
};

const dashboardCache = new Map();
const DASHBOARD_CACHE_TTL = 60 * 1000; // 1 minuto (foi aumentado conforme aprovado)

const top5Cache = new Map();
const TTL_TOP5_MS = 5 * 60 * 1000; // 5 minutos

const lastTrackCache = new Map();
const TTL_LAST_TRACK_MS = 15 * 1000; // 15s
const weeklyTopTrackCache = new Map();
const TTL_WEEKLY_TRACK_MS = 60 * 60 * 1000; // 1h

router.get('/data', requireAuth, async (req, res) => {
    try {
        const activeUsers = await getValidLastFmUsers();
        
        const queryUsers = req.query.user ? (Array.isArray(req.query.user) ? req.query.user : req.query.user.split(',')) : ['group'];
        const isGroup = queryUsers.length === 1 && queryUsers[0] === 'group';
        const period = req.query.period || '7day';

        const cacheKey = `dash_${queryUsers.sort().join('-')}_${period}`;
        const cached = dashboardCache.get(cacheKey);
        
        if (cached && Date.now() - cached.timestamp < DASHBOARD_CACHE_TTL) {
            return res.json(cached.data);
        }

        const usersToFetch = isGroup ? activeUsers : queryUsers;

        // Ao invés de pesadas chamadas pro Last.fm, vamos direto no DB.
        const periodDays = { '7day': 7, '1month': 30, '3month': 90, '6month': 180, '12month': 365, 'overall': 9999 }[period] || 7;
        const fromUts = Math.floor(Date.now() / 1000) - (periodDays * 24 * 60 * 60);

        const query = `
            SELECT s.user, t.artist, t.track, t.image_url, t.genre, COUNT(*) as playcount
            FROM sb_scrobbles s
            JOIN sb_tracks t ON s.trackId = t.id
            WHERE s.uts >= :fromUts AND s.user IN (:usersToFetch)
            GROUP BY s.user, t.artist, t.track, t.image_url, t.genre
        `;
        const [rows] = await sequelize.query(query, { replacements: { fromUts, usersToFetch } });

        const rawData = {};
        usersToFetch.forEach(u => rawData[u] = { artists: {}, tracks: {}, tags: {} });
        
        const trackMetadata = {}; // Store { artist, track, image } by trackKey
        const artistMetadata = {}; // Store { artist, image } by artist

        rows.forEach(r => {
            const user = r.user;
            const count = parseInt(r.playcount);
            const artist = r.artist;
            const trackKey = `${r.artist} - ${r.track}`;
            const genre = r.genre || 'OUTROS';

            if (!trackMetadata[trackKey]) trackMetadata[trackKey] = { artist, track: r.track, image: r.image_url };
            if (!artistMetadata[artist]) artistMetadata[artist] = { artist, image: r.image_url }; // Best effort without querying Artist table again

            if (!rawData[user]) rawData[user] = { artists: {}, tracks: {}, tags: {} };
            
            rawData[user].artists[artist] = (rawData[user].artists[artist] || 0) + count;
            rawData[user].tracks[trackKey] = (rawData[user].tracks[trackKey] || 0) + count;
            rawData[user].tags[genre] = (rawData[user].tags[genre] || 0) + count;
        });

        const sortAndSlice = (obj, limit = 20) => Object.entries(obj)
            .sort((a, b) => b[1] - a[1])
            .slice(0, limit);

        const aggregated = { artists: {}, tracks: {}, tags: {} };
        const individualStats = {};

        for (const user in rawData) {
            // Stats per user (omitted metadata expansion for brevity)
            individualStats[user] = {
                artists: sortAndSlice(rawData[user].artists, 20),
                tracks: sortAndSlice(rawData[user].tracks, 20),
                tags: sortAndSlice(rawData[user].tags, 20)
            };

            for (const [a, c] of Object.entries(rawData[user].artists)) aggregated.artists[a] = (aggregated.artists[a] || 0) + c;
            for (const [t, c] of Object.entries(rawData[user].tracks)) aggregated.tracks[t] = (aggregated.tracks[t] || 0) + c;
            for (const [g, c] of Object.entries(rawData[user].tags)) aggregated.tags[g] = (aggregated.tags[g] || 0) + c;
        }

        const topArtistNames = sortAndSlice(aggregated.artists).map(a => a[0]);
        const realArtists = await Artist.findAll({
            where: { name: { [Op.in]: topArtistNames } },
            attributes: ['name', 'image_url']
        });
        const realArtistImages = {};
        realArtists.forEach(a => realArtistImages[a.name] = a.image_url);

        const topTracksFormatted = sortAndSlice(aggregated.tracks).map(t => ({
            ...trackMetadata[t[0]],
            playcount: t[1]
        }));
        
        const topArtistsFormatted = sortAndSlice(aggregated.artists).map(a => ({
            artist: a[0],
            image: realArtistImages[a[0]] || artistMetadata[a[0]]?.image || null,
            playcount: a[1]
        }));

        const fullResponse = {
            topArtists: topArtistsFormatted,
            topTracks: topTracksFormatted,
            topTags: sortAndSlice(aggregated.tags).map(t => [t[0], t[1]]),
            individualStats,
            activeUsers
        };

        dashboardCache.set(cacheKey, { timestamp: Date.now(), data: fullResponse });
        res.json(fullResponse);
    } catch (error) {
        console.error('API /data Error:', error);
        res.status(500).json({ error: 'Failed to fetch dashboard data' });
    }
});

router.get('/top5', requireAuth, async (req, res) => {
    const now = Date.now();
    let cached = top5Cache.get('top5');
    if (cached && now - cached.timestamp < TTL_TOP5_MS) {
        return res.json(cached.data);
    }

    try {
        const activeUsers = await getValidLastFmUsers();
        if (!activeUsers || activeUsers.length === 0) {
            return res.json({ daily: { tracks: [], artists: [] }, weekly: { tracks: [], artists: [] }, updatedAt: now });
        }

        const getTopTracks = async (days) => {
            const query = `
                SELECT t.artist, t.track, t.album, t.image_url as image, t.preview_url as preview, sub.playcount
                FROM (
                    SELECT trackId, COUNT(*) as playcount
                    FROM sb_scrobbles
                    WHERE uts >= :fromUts AND user IN (:activeUsers)
                    GROUP BY trackId
                    ORDER BY playcount DESC
                    LIMIT 5
                ) sub
                JOIN sb_tracks t ON sub.trackId = t.id
                ORDER BY sub.playcount DESC
            `;
            const fromUts = Math.floor(now / 1000) - (days * 24 * 60 * 60);
            const [results] = await sequelize.query(query, { replacements: { fromUts, activeUsers } });
            return results;
        };

        const getTopArtists = async (days) => {
            const query = `
                SELECT t.artist, a.image_url as image, CAST(SUM(sub.playcount) AS UNSIGNED) as playcount
                FROM (
                    SELECT trackId, COUNT(*) as playcount
                    FROM sb_scrobbles
                    WHERE uts >= :fromUts AND user IN (:activeUsers)
                    GROUP BY trackId
                ) sub
                JOIN sb_tracks t ON sub.trackId = t.id
                LEFT JOIN sb_artists a ON t.artist = a.name
                GROUP BY t.artist
                ORDER BY playcount DESC
                LIMIT 5
            `;
            const fromUts = Math.floor(now / 1000) - (days * 24 * 60 * 60);
            const [results] = await sequelize.query(query, { replacements: { fromUts, activeUsers } });
            return results;
        };

        // Sem mais Sync blocking (Promise.all) aqui! O worker faz isso sozinho.

        const responseData = {
            daily: { tracks: await getTopTracks(1), artists: await getTopArtists(1) },
            weekly: { tracks: await getTopTracks(7), artists: await getTopArtists(7) },
            updatedAt: now
        };

        top5Cache.set('top5', { timestamp: now, data: responseData });
        res.json(responseData);
    } catch (error) {
        console.error('API /top5 Error:', error);
        res.status(500).json({ error: 'Failed to fetch top5 data' });
    }
});

router.get('/widget/:user', requireAuth, async (req, res) => {
    const username = req.params.user;
    const now = Date.now();
    let lastTrackData = lastTrackCache.get(username);
    let weeklyTopData = weeklyTopTrackCache.get(username);

    try {
        if (!lastTrackData || now - lastTrackData.timestamp > TTL_LAST_TRACK_MS) {
            const recentTracks = await lastfm.getRecentTracks(username, 1);
            let lastTrack = null;
            if (recentTracks && recentTracks.length > 0) {
                const track = recentTracks[0];
                const artistName = track.artist['#text'] || track.artist.name;
                
                // Pega track atual do BD ou resolve pra puxar a preview/imagem (lazy load)
                const resolvedTrack = await lastfm.resolveTrackInfo(artistName, track.name);

                lastTrack = {
                    name: track.name,
                    artist: artistName,
                    album: track.album ? track.album['#text'] : '',
                    image: resolvedTrack.image_url,
                    preview: resolvedTrack.preview_url,
                    isNowPlaying: track['@attr'] && track['@attr'].nowplaying === 'true'
                };
            }
            lastTrackData = { timestamp: now, data: lastTrack };
            lastTrackCache.set(username, lastTrackData);
        }

        if (!weeklyTopData || now - weeklyTopData.timestamp > TTL_WEEKLY_TRACK_MS) {
            const fromUts = Math.floor(now / 1000) - (7 * 24 * 60 * 60);
            const query = `
                SELECT t.artist, t.track, t.image_url, t.preview_url, sub.playcount
                FROM (
                    SELECT trackId, COUNT(*) as playcount
                    FROM sb_scrobbles
                    WHERE uts >= :fromUts AND user = :user
                    GROUP BY trackId
                    ORDER BY playcount DESC
                    LIMIT 1
                ) sub
                JOIN sb_tracks t ON sub.trackId = t.id
            `;
            const [results] = await sequelize.query(query, { replacements: { fromUts, user: username } });

            let weeklyTopTrack = null;
            if (results && results.length > 0) {
                const track = results[0];
                weeklyTopTrack = {
                    name: track.track,
                    artist: track.artist,
                    playcount: track.playcount,
                    image: track.image_url,
                    preview: track.preview_url
                };
            }
            weeklyTopData = { timestamp: now, data: weeklyTopTrack };
            weeklyTopTrackCache.set(username, weeklyTopData);
        }

        return res.json({
            user: username,
            lastTrack: lastTrackData.data,
            weeklyTopTrack: weeklyTopData.data
        });

    } catch (error) {
        console.error('Widget API Error:', error);
        return res.status(500).json({ error: 'Erro ao buscar os dados do widget.' });
    }
});

module.exports = router;
