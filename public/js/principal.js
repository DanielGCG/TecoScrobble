import { buscarDadosPainel } from './api.js';
import { criarControladorFiltros } from './componentes/filtros.js';
import {
    construirMapaCoresGeneros,
    renderizarGraficoGeneros,
    renderizarGraficoHorario,
    renderizarGraficoEvolucao,
    destruirGraficos
} from './componentes/graficos.js';
import { renderizarMapaMundi, destruirMapaMundi } from './componentes/mapaMundi.js';
import { renderizarListaTop, renderizarListasVazias } from './componentes/listaTop.js';
import { iniciarPreviewAudio, pararPreview } from './util/previewAudio.js';

const CONFIGS_LISTAS_TOP = [
    {
        id: 'topArtistsList',
        chaveDados: 'topArtists',
        mensagemVazia: 'Nenhum artista encontrado no período.',
        obterTitulo: (a) => a.artist,
        obterSubtitulo: (a) => a.area
    },
    {
        id: 'topAlbumsList',
        chaveDados: 'topAlbums',
        mensagemVazia: 'Nenhum álbum encontrado no período.',
        obterTitulo: (al) => al.album,
        obterSubtitulo: (al) => al.artist
    },
    {
        id: 'topTracksList',
        chaveDados: 'topTracks',
        mensagemVazia: 'Nenhuma música encontrada no período.',
        obterTitulo: (t) => t.track,
        obterSubtitulo: (t) => t.artist,
        obterPreview: (t) => t.preview
    }
];

let controladorFiltros = null;
let controladorRequisicao = null;

document.addEventListener('DOMContentLoaded', () => {
    iniciarPreviewAudio();
    controladorFiltros = criarControladorFiltros({ aoAplicar: carregarPainel });
    carregarPainel();
});

async function carregarPainel() {
    const parametros = controladorFiltros.obterParametros();
    if (parametros.nenhumUsuarioSelecionado) {
        renderizarSelecaoVazia();
        return;
    }

    if (controladorRequisicao) controladorRequisicao.abort();
    const controller = new AbortController();
    controladorRequisicao = controller;

    definirCarregando(true);
    try {
        const dados = await buscarDadosPainel(parametros, { signal: controller.signal });
        controladorFiltros.popularUsuarios(dados.activeUsers);
        renderizarPainel(dados);
    } catch (erro) {
        if (erro.name === 'AbortError') return;
        console.error(erro);
        if (erro.message === 'AUTH_ERROR') {
            document.getElementById('errorMsg').style.display = 'block';
            document.getElementById('contentArea').style.display = 'none';
        } else {
            alert('Erro ao carregar os dados. Verifique a conexão com a API.');
        }
    } finally {
        if (controladorRequisicao === controller) {
            controladorRequisicao = null;
            definirCarregando(false);
        }
    }
}

function renderizarPainel(dados) {
    document.getElementById('contentArea').style.display = 'flex';
    renderizarIndicadores(dados);

    const nomesGeneros = (dados.topTags || []).slice(0, 10).map(t => t[0]);
    const mapaCores = construirMapaCoresGeneros(nomesGeneros.concat('Outros'));

    renderizarGraficoGeneros(dados.topTags || [], dados.totalScrobbles || 0, mapaCores);
    renderizarGraficoHorario(dados.hourlyActivity || []);
    renderizarGraficoEvolucao(dados.genreTimeline, mapaCores);
    renderizarMapaMundi(dados.countryActivity || []);

    for (const cfg of CONFIGS_LISTAS_TOP) {
        renderizarListaTop(cfg.id, dados[cfg.chaveDados], cfg);
    }
}

function renderizarIndicadores(dados) {
    document.getElementById('kpiTotalScrobbles').textContent = (dados.totalScrobbles || 0).toLocaleString('pt-BR');
    document.getElementById('kpiTotalArtists').textContent = (dados.totalArtists || 0).toLocaleString('pt-BR');
    document.getElementById('kpiTotalTracks').textContent = (dados.totalTracks || 0).toLocaleString('pt-BR');
    document.getElementById('kpiTotalMinutes').textContent = (dados.totalMinutes || 0).toLocaleString('pt-BR');
}

function renderizarSelecaoVazia() {
    pararPreview();
    destruirGraficos();
    destruirMapaMundi();
    renderizarIndicadores({ totalScrobbles: 0, totalArtists: 0, totalTracks: 0, totalMinutes: 0 });
    renderizarListasVazias(
        CONFIGS_LISTAS_TOP.map(c => c.id),
        'Selecione pelo menos um usuário para visualizar os dados.'
    );
}

function definirCarregando(carregando) {
    const botaoAtualizar = document.getElementById('btnRefresh');
    botaoAtualizar.disabled = carregando;
    botaoAtualizar.textContent = carregando ? 'Carregando...' : 'Atualizar';
    document.getElementById('contentArea').style.opacity = carregando ? '0.5' : '1';
    if (carregando) document.getElementById('errorMsg').style.display = 'none';
}
