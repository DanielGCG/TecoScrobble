const { Op, col, literal } = require('sequelize');
const { sequelize, Track, Album, Artist } = require('../config/banco');
const { ehErroCancelamento, extrairGenero } = require('./rateLimiter');
const listenbrainz = require('./listenbrainz');
const musicbrainz = require('./musicbrainz');
const deezer = require('./deezer');
const workerSincronizacao = require('./workerSincronizacao');
const WorkerBase = require('./workerBase');

const INTERVALO_ATIVO_MS = 1000;
const INTERVALO_OCIOSO_MS = 20 * 1000;
const RECHECK_MS = 24 * 60 * 60 * 1000;
const CONCORRENCIA_DEEZER = 5;

const precisaSync = (colSync, incompleto) => ({
    [Op.or]: [
        { [colSync]: null },
        { [colSync]: { [Op.lt]: new Date(Date.now() - RECHECK_MS) }, ...incompleto }
    ]
});

const preencherSeNulo = (Model, where, dados) => Promise.all(
    Object.entries(dados)
        .filter(([, v]) => v !== null && v !== undefined)
        .map(([k, v]) => Model.update({ [k]: v }, { where: { ...where, [k]: null } }))
);

class WorkerEnriquecimento extends WorkerBase {
    constructor() { super('WorkerEnriquecimento'); }

    async executar() {
        await this.propagarLocais().catch(() => {});
        const { pendentes } = await this.obterResumo().catch(() => ({ pendentes: {} }));
        console.log(`[Enrich] Estado inicial:`, JSON.stringify(pendentes));
        return Promise.allSettled([
            this.rodarPipeline('LB', () => this.passoListenBrainz()),
            this.rodarPipeline('MB', () => this.passoMusicBrainz()),
            this.rodarPipeline('Deezer', () => this.passoDeezer())
        ]);
    }

    async propagarLocais() {
        await sequelize.query(`
            UPDATE sb_tracks t
            LEFT JOIN sb_albums al ON al.id = t.albumId
            LEFT JOIN sb_artists a ON a.id = t.artistId
            SET
                t.image_url = COALESCE(t.image_url, al.cover_url),
                t.release_year = COALESCE(t.release_year, al.release_year),
                t.genre = COALESCE(t.genre, al.genre, a.genre)
            WHERE (t.image_url IS NULL AND al.cover_url IS NOT NULL)
               OR (t.release_year IS NULL AND al.release_year IS NOT NULL)
               OR (t.genre IS NULL AND COALESCE(al.genre, a.genre) IS NOT NULL)
        `);
        await sequelize.query(`
            UPDATE sb_tracks t
            SET t.media_synced_at = NOW()
            WHERE t.media_synced_at IS NULL
              AND t.image_url IS NOT NULL AND t.release_year IS NOT NULL AND t.genre IS NOT NULL
        `);
    }

    async rodarPipeline(nome, passo) {
        while (await this.aguardarSePausado()) {
            let trabalhou = false;
            try {
                trabalhou = await passo();
            } catch (erro) {
                if (!ehErroCancelamento(erro) && this.emExecucao) console.error(`[Enrich:${nome}] ${erro.message}`);
            }
            if (this.podeExecutar()) await this.aguardar(trabalhou ? INTERVALO_ATIVO_MS : INTERVALO_OCIOSO_MS);
        }
    }

    // 1. ListenBrainz (batch: gênero, ano, duração, área)

    async passoListenBrainz() {
        if (workerSincronizacao.temHistoricoPendente()) return false;
        const f = await this.enriquecerFaixasLB();
        const a = this.podeExecutar() ? await this.enriquecerArtistasLB() : false;
        return f || a;
    }

    async enriquecerFaixasLB() {
        const pendentes = await Track.findAll({
            attributes: ['id', 'artistId', 'albumId', 'recording_mbid', 'duration_ms', 'release_year'],
            where: {
                recording_mbid: { [Op.not]: null },
                ...precisaSync('metadata_synced_at', { [Op.or]: [{ genre: null }, { release_year: null }] })
            },
            order: [[literal('metadata_synced_at IS NULL'), 'DESC'], ['metadata_synced_at', 'ASC']],
            limit: 100,
            raw: true
        });
        if (!pendentes.length) return false;

        const payload = await listenbrainz.buscarMetadadosGravacoes([...new Set(pendentes.map(t => t.recording_mbid))]);
        if (!this.emExecucao) return true;

        const agora = new Date();
        await Promise.all(pendentes.map(async (t) => {
            const info = payload[t.recording_mbid];
            const genero = extrairGenero(info?.tag?.recording) || extrairGenero(info?.tag?.release_group) || extrairGenero(info?.tag?.artist);
            const ano = listenbrainz.extrairAnoLancamento(info);
            const artista = info?.artist?.artists?.[0];

            await Track.update({
                metadata_synced_at: agora,
                ...(genero && { genre: genero }),
                ...(!t.duration_ms && info?.recording?.length && { duration_ms: parseInt(info.recording.length, 10) }),
                ...(!t.release_year && ano && { release_year: ano })
            }, { where: { id: t.id } });

            if (artista) await preencherSeNulo(Artist, { id: t.artistId }, { area: artista.area, mbid: artista.artist_mbid });
            if (t.albumId) {
                await preencherSeNulo(Album, { id: t.albumId }, {
                    release_year: ano,
                    genre: extrairGenero(info?.tag?.release_group)
                });
            }
        }));

        console.log(`[Enrich:LB] Faixas +${pendentes.length}`);
        return true;
    }

    async enriquecerArtistasLB() {
        const pendentes = await Artist.findAll({
            attributes: ['id', 'mbid', 'area'],
            where: precisaSync('metadata_synced_at', { mbid: { [Op.not]: null }, [Op.or]: [{ area: null }, { genre: null }] }),
            order: [[literal('metadata_synced_at IS NULL'), 'DESC'], [literal('mbid IS NULL'), 'ASC'], ['id', 'ASC']],
            limit: 50,
            raw: true
        });
        if (!pendentes.length) return false;

        const mbids = [...new Set(pendentes.map(a => a.mbid).filter(Boolean))];
        const itens = mbids.length ? await listenbrainz.buscarMetadadosArtistas(mbids) : [];
        if (!this.emExecucao) return true;
        if (mbids.length >= 5 && !itens.length) {
            console.warn(`[Enrich:LB] Retornou 0/${mbids.length} artistas. Lote adiado.`);
            return false;
        }

        const porMbid = new Map(itens.filter(i => i?.artist_mbid).map(i => [i.artist_mbid.toLowerCase(), i]));
        const agora = new Date();

        await Promise.all(pendentes.map(async (a) => {
            const info = a.mbid ? porMbid.get(a.mbid.toLowerCase()) : null;
            const tags = (info?.tag?.artist || []).slice().sort((x, y) => (y?.count || 0) - (x?.count || 0));
            const genero = extrairGenero(tags);
            const area = info?.area || a.area || null;

            await Artist.update({
                area,
                type: info?.type || null,
                begin_year: info?.begin_year || null,
                tags: tags.length ? JSON.stringify(tags.slice(0, 10)) : null,
                metadata_synced_at: agora,
                ...(genero && { genre: genero }),
                ...(area && { country_synced_at: agora })
            }, { where: { id: a.id } });

            if (genero) await preencherSeNulo(Track, { artistId: a.id }, { genre: genero });
        }));

        console.log(`[Enrich:LB] Artistas +${pendentes.length}`);
        return true;
    }

    // 2. MusicBrainz (país que não foi coletado no ListenBrainz)

    async passoMusicBrainz() {
        const pendentes = await Artist.findAll({
            attributes: ['id', 'name', 'mbid'],
            where: {
                metadata_synced_at: { [Op.not]: null },
                area: null,
                ...precisaSync('country_synced_at', {})
            },
            order: [[literal('country_synced_at IS NULL'), 'DESC'], ['country_synced_at', 'ASC']],
            limit: 10,
            raw: true
        });
        if (!pendentes.length) return false;

        const agora = new Date();
        let ok = 0;
        for (const a of pendentes) {
            if (!this.podeExecutar()) break;
            try {
                const info = await musicbrainz.buscarDadosArtista(a.name, a.mbid);
                if (!this.emExecucao) break;
                await Artist.update({ country_synced_at: agora }, { where: { id: a.id } });
                if (info) {
                    await preencherSeNulo(Artist, { id: a.id }, { area: info.area, mbid: info.mbid, type: info.type, begin_year: info.begin_year, genre: info.genre });
                    if (info.genre) await preencherSeNulo(Track, { artistId: a.id }, { genre: info.genre });
                    if (info.area) ok += 1;
                }
            } catch (erro) {
                if (ehErroCancelamento(erro) || !this.emExecucao) break;
                console.error(`[Enrich:MB] "${a.name}": ${erro.message}`);
            }
        }
        console.log(`[Enrich:MB] Países ${ok}/${pendentes.length}`);
        return true;
    }

    // 3. Deezer (paralelo 5x: capas/fotos, gênero e ano de lançamento)

    async passoDeezer() {
        const a = await this.enriquecerAlbunsDeezer();
        const f = this.podeExecutar() ? await this.enriquecerFotosDeezer() : false;
        const t = this.podeExecutar() ? await this.enriquecerFaixasDeezer() : false;
        return a || f || t;
    }

    async enriquecerAlbunsDeezer() {
        const pendentes = await Album.findAll({
            attributes: ['id', 'artistId', 'title', 'release_year', 'genre', [col('Artist.name'), 'artistName']],
            include: [{ model: Artist, attributes: [], required: true }],
            where: precisaSync('cover_synced_at', { [Op.or]: [{ cover_url: null }, { release_year: null }, { genre: null }] }),
            order: [[literal('`Album`.`cover_synced_at` IS NULL'), 'DESC'], ['cover_synced_at', 'ASC']],
            limit: 20,
            raw: true
        });
        const n = await this.emParalelo(pendentes, async (al) => {
            const info = await deezer.obterInfoAlbum(al.artistName, al.title);
            const ano = al.release_year || info.release_year;
            const genero = al.genre || info.genre;
            await Album.update({ cover_url: info.cover_url, cover_synced_at: new Date(), ...(ano && { release_year: ano }), ...(genero && { genre: genero }) }, { where: { id: al.id } });
            await preencherSeNulo(Track, { albumId: al.id }, { image_url: info.cover_url, release_year: ano, genre: genero });
            if (genero) await preencherSeNulo(Artist, { id: al.artistId }, { genre: genero });
        });
        if (n) console.log(`[Enrich:Deezer] Álbuns +${n}`);
        return n > 0;
    }

    async enriquecerFotosDeezer() {
        const pendentes = await Artist.findAll({
            attributes: ['id', 'name'],
            where: precisaSync('image_synced_at', { image_url: null }),
            order: [[literal('image_synced_at IS NULL'), 'DESC'], ['image_synced_at', 'ASC']],
            limit: 20,
            raw: true
        });
        const n = await this.emParalelo(pendentes, async (a) => {
            const image_url = await deezer.obterFotoArtista(a.name);
            await Artist.update({ image_url, image_synced_at: new Date() }, { where: { id: a.id } });
        });
        if (n) console.log(`[Enrich:Deezer] Fotos +${n}`);
        return n > 0;
    }

    async enriquecerFaixasDeezer() {
        await this.propagarLocais();
        const pendentes = await Track.findAll({
            attributes: ['id', 'artistId', 'artist', 'track', 'image_url', 'genre', 'release_year', [col('Artist.genre'), 'artistGenre']],
            include: [{ model: Artist, attributes: [], required: true }, { model: Album, attributes: [], required: false }],
            where: {
                [Op.and]: [
                    precisaSync('media_synced_at', {}),
                    { [Op.or]: [{ albumId: null }, { '$Album.cover_synced_at$': { [Op.not]: null } }] },
                    { [Op.or]: [{ image_url: null }, { release_year: null }, { genre: null }] }
                ]
            },
            order: [[literal('`Track`.`media_synced_at` IS NULL'), 'DESC'], ['media_synced_at', 'ASC']],
            limit: 20,
            raw: true,
            subQuery: false
        });
        const n = await this.emParalelo(pendentes, async (t) => {
            const info = await deezer.obterInfoFaixa(t.artist, t.track, { incluirDetalhesAlbum: !t.release_year || (!t.genre && !t.artistGenre) });
            const genero = t.genre || t.artistGenre || info.genre;
            await Track.update({
                media_synced_at: new Date(),
                image_url: t.image_url || info.image_url,
                ...(genero && { genre: genero }),
                ...(!t.release_year && info.release_year && { release_year: info.release_year })
            }, { where: { id: t.id } });
            if (genero) await preencherSeNulo(Artist, { id: t.artistId }, { genre: genero });
        });
        if (n) console.log(`[Enrich:Deezer] Faixas +${n}`);
        return n > 0;
    }

    async emParalelo(itens, tarefa) {
        if (!itens.length) return 0;
        let idx = 0, ok = 0;
        await Promise.all(Array.from({ length: Math.min(CONCORRENCIA_DEEZER, itens.length) }, async () => {
            while (this.podeExecutar() && idx < itens.length) {
                const item = itens[idx++];
                try { await tarefa(item); ok += 1; }
                catch (e) { if (ehErroCancelamento(e) || !this.emExecucao) break; console.error(`[Enrich:Deezer] #${item.id}: ${e.message}`); }
            }
        }));
        return ok;
    }

    async obterResumo() {
        const [faixasLB, faixasSemMbid, artistasLB, paisesMB, albunsDeezer, fotosDeezer, faixasDeezer] = await Promise.all([
            Track.count({ where: { metadata_synced_at: null, recording_mbid: { [Op.not]: null } } }),
            Track.count({ where: { recording_mbid: null } }),
            Artist.count({ where: { metadata_synced_at: null } }),
            Artist.count({ where: { metadata_synced_at: { [Op.not]: null }, area: null, country_synced_at: null } }),
            Album.count({ where: { cover_synced_at: null } }),
            Artist.count({ where: { image_synced_at: null } }),
            Track.count({ where: { media_synced_at: null } })
        ]);
        return { ...this.obterEstado(), pendentes: { faixasLB, faixasSemMbid, artistasLB, paisesMB, albunsDeezer, fotosDeezer, faixasDeezer } };
    }
}

module.exports = new WorkerEnriquecimento();
