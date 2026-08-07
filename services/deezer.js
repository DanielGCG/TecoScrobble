const axios = require('axios');
const { Track, Artist } = require('../config/db');

const deezer = {
    async getArtistImage(artistName) {
        try {
            const res = await axios.get(`https://api.deezer.com/search/artist?q=${encodeURIComponent(artistName)}`);
            if (res.data && res.data.data && res.data.data.length > 0) {
                const artist = res.data.data[0];
                const pic = artist.picture_xl || artist.picture_large || artist.picture_medium || null;
                // Ignorar a imagem genérica do Deezer (hash MD5 vazio)
                if (pic && pic.includes('d41d8cd98f00b204e9800998ecf8427e')) {
                    return null;
                }
                return pic;
            }
        } catch (e) {
            console.error(`[Deezer] Erro ao buscar foto do artista ${artistName}:`, e.message);
        }
        return null;
    },

    async getTrackInfo(artistName, trackName) {
        try {
            // 1. Busca mais precisa no Deezer usando filtros strict
            const strictQuery = `artist:"${artistName}" track:"${trackName}"`;
            let res = await axios.get(`https://api.deezer.com/search/track?q=${encodeURIComponent(strictQuery)}`);
            
            // 2. Se falhar, tenta uma busca solta (Loose Search)
            if (!res.data || !res.data.data || res.data.data.length === 0) {
                const looseQuery = `${artistName} ${trackName}`;
                res = await axios.get(`https://api.deezer.com/search/track?q=${encodeURIComponent(looseQuery)}`);
            }

            if (res.data && res.data.data && res.data.data.length > 0) {
                // Tenta priorizar a faixa original ou pega a primeira
                let track = res.data.data.find(t => t.artist.name.toLowerCase() === artistName.toLowerCase()) || res.data.data[0];
                return {
                    preview_url: track.preview || null,
                    image_url: track.album ? (track.album.cover_xl || track.album.cover_large || track.album.cover_medium) : null
                };
            }
        } catch (e) {
            console.error(`[Deezer] Erro ao buscar infos da faixa ${trackName} de ${artistName}:`, e.message);
        }
        return { preview_url: null, image_url: null };
    }
};

module.exports = deezer;
