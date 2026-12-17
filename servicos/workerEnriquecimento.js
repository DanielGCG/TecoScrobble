const { Op, col } = require('sequelize');
const { Track, Album, Artist } = require('../config/banco');
const listenbrainz = require('./listenbrainz');
const deezer = require('./deezer');
const WorkerBase = require('./workerBase');

const INTERVALO_ATIVO_MS = 2 * 1000;
const INTERVALO_OCIOSO_MS = 30 * 1000;
const ATRASO_DEEZER_MS = 150;

class WorkerEnriquecimento extends WorkerBase {
    constructor() {
        super('WorkerEnriquecimento');
    }

    async executar() {
        const etapas = [
            ['MetadadosFaixas', () => this.enriquecerMetadadosFaixas()],
            ['MetadadosArtistas', () => this.enriquecerMetadadosArtistas()],
            ['FotosArtistas', () => this.enriquecerFotosArtistas()],
            ['AlbunsDeezer', () => this.enriquecerAlbunsDeezer()],
            ['MidiaEGeneroFaixas', () => this.enriquecerMidiaEGeneroFaixas()]
        ];

        while (this.emExecucao) {
            let executouAlgo = false;

            for (const [nomeEtapa, executarEtapa] of etapas) {
                if (!this.emExecucao) break;
                try {
                    if (await executarEtapa()) executouAlgo = true;
                } catch (erro) {
                    console.error(`[WorkerEnriquecimento] Erro em ${nomeEtapa}:`, erro.message);
                }
            }

            if (!this.emExecucao) break;
            await this.aguardar(executouAlgo ? INTERVALO_ATIVO_MS : INTERVALO_OCIOSO_MS);
        }
    }

    async enriquecerMetadadosFaixas() {
        const pendentes = await Track.findAll({
            attributes: ['id', 'albumId', 'recording_mbid', 'duration_ms'],
            where: { metadata_synced_at: null, recording_mbid: { [Op.not]: null } },
            limit: 50,
            raw: true
        });
        if (!pendentes.length) return false;

        const agora = new Date();
        const mbids = Array.from(new Set(pendentes.map(t => t.recording_mbid)));
        const payload = await listenbrainz.buscarMetadadosGravacoes(mbids);

        await Promise.all(pendentes.map(async (t) => {
            const info = payload[t.recording_mbid];
            const genero = info?.tag
                ? (listenbrainz.extrairGeneroPrincipal(info.tag.recording)
                    || listenbrainz.extrairGeneroPrincipal(info.tag.release_group)
                    || listenbrainz.extrairGeneroPrincipal(info.tag.artist))
                : null;

            const atualizacao = { metadata_synced_at: agora };
            if (genero) atualizacao.genre = genero;
            if (!t.duration_ms && info?.recording?.length) atualizacao.duration_ms = parseInt(info.recording.length, 10);

            await Track.update(atualizacao, { where: { id: t.id } });

            if (t.albumId && info?.release?.caa_id && info?.release?.caa_release_mbid) {
                await Album.update(
                    { caa_id: info.release.caa_id, caa_release_mbid: info.release.caa_release_mbid },
                    { where: { id: t.albumId, caa_id: null } }
                );
            }
        }));
        return true;
    }

    async enriquecerMetadadosArtistas() {
        const pendentes = await Artist.findAll({
            attributes: ['id', 'mbid'],
            where: { metadata_synced_at: null, mbid: { [Op.not]: null } },
            limit: 25,
            raw: true
        });
        if (!pendentes.length) return false;

        const agora = new Date();
        const mbids = Array.from(new Set(pendentes.map(a => a.mbid)));
        const itens = await listenbrainz.buscarMetadadosArtistas(mbids);
        const porMbid = new Map(itens.filter(i => i?.artist_mbid).map(i => [i.artist_mbid, i]));

        await Promise.all(pendentes.map(async (a) => {
            const info = porMbid.get(a.mbid);
            const tagsBrutas = info?.tag?.artist || [];
            const tagsOrdenadas = tagsBrutas.slice().sort((x, y) => (y?.count || 0) - (x?.count || 0));
            const genero = listenbrainz.extrairGeneroPrincipal(tagsOrdenadas);

            const atualizacao = {
                area: info?.area || null,
                type: info?.type || null,
                begin_year: info?.begin_year || null,
                tags: tagsOrdenadas.length > 0 ? JSON.stringify(tagsOrdenadas.slice(0, 10)) : null,
                metadata_synced_at: agora
            };
            if (genero) atualizacao.genre = genero;

            await Artist.update(atualizacao, { where: { id: a.id } });
            if (genero) {
                await Track.update({ genre: genero }, { where: { artistId: a.id, genre: null } });
            }
        }));
        return true;
    }

    async enriquecerFotosArtistas() {
        const pendentes = await Artist.findAll({
            attributes: ['id', 'name'],
            where: { image_synced_at: null },
            order: [['id', 'ASC']],
            limit: 10,
            raw: true
        });
        if (!pendentes.length) return false;

        const agora = new Date();
        for (const a of pendentes) {
            if (!this.emExecucao) return true;
            let imagem = await deezer.obterFotoArtista(a.name);
            if (!imagem) {
                const fallback = await Track.findOne({
                    attributes: ['image_url'],
                    where: { artistId: a.id, image_url: { [Op.not]: null } },
                    raw: true
                });
                if (fallback) imagem = fallback.image_url;
            }
            await Artist.update({ image_url: imagem, image_synced_at: agora }, { where: { id: a.id } });
            await this.aguardar(ATRASO_DEEZER_MS);
        }
        return true;
    }

    async enriquecerAlbunsDeezer() {
        const pendentes = await Album.findAll({
            attributes: ['id', 'artistId', 'title', 'caa_id', 'caa_release_mbid', [col('Artist.name'), 'artistName']],
            include: [{ model: Artist, attributes: [], required: true }],
            where: { cover_synced_at: null },
            order: [['id', 'ASC']],
            limit: 10,
            raw: true
        });
        if (!pendentes.length) return false;

        const agora = new Date();
        for (const al of pendentes) {
            if (!this.emExecucao) return true;
            const info = await deezer.obterInfoAlbum(al.artistName, al.title);
            const urlCapa = info.cover_url || listenbrainz.montarUrlCapaCaa(al.caa_release_mbid, al.caa_id, 250);

            await Album.update({ cover_url: urlCapa, cover_synced_at: agora }, { where: { id: al.id } });

            if (urlCapa) {
                await Track.update({ image_url: urlCapa }, { where: { albumId: al.id, image_url: null } });
            }
            if (info.genre) {
                await Promise.all([
                    Track.update({ genre: info.genre }, { where: { albumId: al.id, genre: null } }),
                    Artist.update({ genre: info.genre }, { where: { id: al.artistId, genre: null } })
                ]);
            }
            await this.aguardar(ATRASO_DEEZER_MS);
        }
        return true;
    }

    async enriquecerMidiaEGeneroFaixas() {
        const pendentes = await Track.findAll({
            attributes: ['id', 'artistId', 'artist', 'track', 'image_url', 'genre', [col('Artist.genre'), 'artistGenre']],
            include: [{ model: Artist, attributes: [], required: true }],
            where: {
                media_synced_at: null,
                [Op.or]: [
                    { image_url: null },
                    {
                        genre: null,
                        '$Artist.genre$': null,
                        [Op.or]: [
                            { metadata_synced_at: { [Op.not]: null } },
                            { recording_mbid: null }
                        ]
                    }
                ]
            },
            order: [['id', 'ASC']],
            limit: 10,
            raw: true,
            subQuery: false
        });
        if (!pendentes.length) return false;

        const agora = new Date();
        for (const t of pendentes) {
            if (!this.emExecucao) return true;
            const info = await deezer.obterInfoFaixa(t.artist, t.track);
            let genero = t.genre || t.artistGenre || null;
            if (!genero && info.album_id) {
                genero = await deezer.obterGeneroAlbum(info.album_id);
            }

            const atualizacao = {
                image_url: t.image_url || info.image_url || null,
                media_synced_at: agora
            };
            if (genero) atualizacao.genre = genero;

            await Track.update(atualizacao, { where: { id: t.id } });
            if (genero && !t.artistGenre) {
                await Artist.update({ genre: genero }, { where: { id: t.artistId, genre: null } });
            }
            await this.aguardar(ATRASO_DEEZER_MS);
        }
        return true;
    }
}

module.exports = new WorkerEnriquecimento();
