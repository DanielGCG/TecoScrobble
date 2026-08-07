const axios = require('axios');
const { Scrobble, Track, Artist, sequelize } = require('../config/db');
const deezer = require('./deezer');
const { Op } = require('sequelize');
require('dotenv').config();

const API_KEY = process.env.LASTFM_API_KEY;
const BASE_URL = 'https://ws.audioscrobbler.com/2.0/';

const lastfm = {
  async _request(params, retries = 3) {
    for (let i = 0; i < retries; i++) {
        try {
            return await axios.get(BASE_URL, { params, timeout: 10000 });
        } catch (error) {
            const isRateLimit = error.response && error.response.status === 429;
            const isNetworkError = !error.response;
            if (i < retries - 1 && (isRateLimit || isNetworkError || error.response.status >= 500)) {
                const delay = (i + 1) * 2000;
                await new Promise(r => setTimeout(r, delay));
                continue;
            }
            throw error;
        }
    }
  },

  async getRecentTracks(user, limit = 50, toUts = null) {
    try {
      const params = {
          method: 'user.getrecenttracks',
          user,
          api_key: API_KEY,
          format: 'json',
          limit,
          extended: 1
      };
      if (toUts) params.to = toUts;

      const response = await this._request(params);
      const tracks = response.data?.recenttracks?.track;
      if (!tracks) return [];
      return Array.isArray(tracks) ? tracks : [tracks];
    } catch (error) {
      console.error(`[Last.fm] Erro getRecentTracks para ${user}:`, error.message);
      return [];
    }
  },

  async getTrackTags(artist, track) {
    try {
      const response = await this._request({ method: 'track.gettoptags', artist, track, api_key: API_KEY, format: 'json' });
      const tags = response.data?.toptags?.tag;
      return tags ? (Array.isArray(tags) ? tags.slice(0, 10) : [tags]) : [];
    } catch (e) { return []; }
  },

  async getArtistTags(artist) {
    try {
      const response = await this._request({ method: 'artist.gettoptags', artist, api_key: API_KEY, format: 'json' });
      const tags = response.data?.toptags?.tag;
      return tags ? (Array.isArray(tags) ? tags.slice(0, 10) : [tags]) : [];
    } catch (e) { return []; }
  },

  _mapTagsToGenre(tags) {
    const genreWhitelist = {
        'pop': 'POP', 'dance-pop': 'POP', 'synthpop': 'POP', 'electropop': 'POP', 'indie pop': 'POP',
        'k-pop': 'POP ASIÁTICO', 'j-pop': 'POP ASIÁTICO',
        'rock': 'ROCK', 'alternative rock': 'ROCK', 'indie rock': 'ROCK', 'classic rock': 'ROCK',
        'metal': 'METAL', 'heavy metal': 'METAL', 'metalcore': 'METAL',
        'punk': 'PUNK', 'post-punk': 'PUNK', 'pop punk': 'PUNK', 'emo': 'PUNK',
        'mpb': 'MPB', 'brazilian': 'MPB', 'bossa nova': 'MPB',
        'samba': 'SAMBA / PAGODE', 'pagode': 'SAMBA / PAGODE',
        'sertanejo': 'SERTANEJO', 'forro': 'FORRÓ', 'forró': 'FORRÓ',
        'funk carioca': 'FUNK', 'funk': 'FUNK',
        'hip hop': 'RAP / HIP-HOP', 'rap': 'RAP / HIP-HOP',
        'trap': 'TRAP / PHONK', 'phonk': 'TRAP / PHONK',
        'r&b': 'R&B / SOUL', 'soul': 'R&B / SOUL',
        'reggaeton': 'LATIN', 'latin': 'LATIN', 'bachata': 'LATIN',
        'electronic': 'ELETRÔNICA', 'house': 'ELETRÔNICA', 'techno': 'ELETRÔNICA', 'dance': 'ELETRÔNICA', 'edm': 'ELETRÔNICA',
        'indie': 'INDIE / ALT', 'alternative': 'INDIE / ALT',
        'jazz': 'JAZZ / BLUES', 'blues': 'JAZZ / BLUES',
        'country': 'COUNTRY / FOLK', 'folk': 'COUNTRY / FOLK',
        'classical': 'CLÁSSICA / INST', 'instrumental': 'CLÁSSICA / INST',
        'soundtrack': 'OST', 'ost': 'OST', 'musical': 'MUSICAL'
    };
    
    let genre = null;
    if (tags?.length > 0) {
        for (const tag of tags) {
            const tagName = (tag?.name || tag?.['#text'] || '').toLowerCase();
            if (genreWhitelist[tagName]) return genreWhitelist[tagName];
            
            for (const [key, value] of Object.entries(genreWhitelist)) {
                if (tagName.includes(key) || tagName.includes(key.replace('-', ' '))) return value;
            }
        }
        
        const firstTag = (tags[0]?.name || tags[0]?.['#text'] || '').toLowerCase();
        if (firstTag.includes('pop')) return 'POP';
        if (firstTag.includes('rock')) return 'ROCK';
        if (firstTag.includes('metal')) return 'METAL';
        if (firstTag.includes('rap') || firstTag.includes('hip hop')) return 'RAP / HIP-HOP';
        if (firstTag.includes('electronic') || firstTag.includes('dance')) return 'ELETRÔNICA';
        if (firstTag.includes('indie')) return 'INDIE / ALT';
        if (firstTag.includes('brazilian')) return 'MPB';
    }
    return 'OUTROS';
  },

  async resolveTrackInfo(artistName, trackName) {
    // Tenta encontrar a track no DB
    let track = await Track.findOne({ where: { artist: artistName, track: trackName } });
    
    if (!track) {
        // Se não existir, resolve o gênero, capa e preview (Deezer + Last.fm)
        const trackTags = await this.getTrackTags(artistName, trackName);
        let genre = this._mapTagsToGenre(trackTags);
        
        if (genre === 'OUTROS') {
            const artistTags = await this.getArtistTags(artistName);
            genre = this._mapTagsToGenre(artistTags);
        }

        // Buscar informações do Deezer
        const deezerInfo = await deezer.getTrackInfo(artistName, trackName);

        track = await Track.create({
            artist: artistName,
            track: trackName,
            genre: genre,
            image_url: deezerInfo.image_url,
            preview_url: deezerInfo.preview_url
        });
    } else if (!track.image_url || !track.preview_url || !track.genre || track.genre === 'OUTROS') {
        // Enriquecer registro existente (Lazy Load)
        let updated = false;
        if (!track.genre || track.genre === 'OUTROS') {
            const trackTags = await this.getTrackTags(artistName, trackName);
            let genre = this._mapTagsToGenre(trackTags);
            if (genre === 'OUTROS') {
                const artistTags = await this.getArtistTags(artistName);
                genre = this._mapTagsToGenre(artistTags);
            }
            track.genre = genre;
            updated = true;
        }
        if (!track.image_url || !track.preview_url) {
            const deezerInfo = await deezer.getTrackInfo(artistName, trackName);
            if (deezerInfo.image_url) track.image_url = deezerInfo.image_url;
            if (deezerInfo.preview_url) track.preview_url = deezerInfo.preview_url;
            updated = true;
        }
        if (updated) await track.save();
    }
    return track;
  },

  async resolveArtistImage(artistName) {
      let artist = await Artist.findOne({ where: { name: artistName } });
      
      const fetchImageWithFallback = async (name) => {
          let img = await deezer.getArtistImage(name);
          if (!img) {
              // Plano B: Pega a capa de algum álbum desse artista salvo no DB
              const fallbackTrack = await Track.findOne({ 
                  where: { artist: name, image_url: { [Op.not]: null } } 
              });
              if (fallbackTrack) {
                  img = fallbackTrack.image_url;
              }
          }
          return img;
      };

      if (!artist) {
          const image_url = await fetchImageWithFallback(artistName);
          artist = await Artist.create({ name: artistName, image_url });
      } else if (!artist.image_url) {
          const image_url = await fetchImageWithFallback(artistName);
          if (image_url) {
              artist.image_url = image_url;
              await artist.save();
          }
      }
      return artist;
  }
};

module.exports = lastfm;
