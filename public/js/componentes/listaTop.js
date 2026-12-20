import { escaparHtml } from '../util/formatacao.js';

export function renderizarListaTop(idContainer, itens, opcoes) {
    const container = document.getElementById(idContainer);
    if (!container) return;

    const limite = opcoes.limite || 20;
    const mensagemVazia = opcoes.mensagemVazia || 'Sem dados para exibir.';
    const obterTitulo = opcoes.obterTitulo;
    const obterSubtitulo = opcoes.obterSubtitulo || (() => '');
    const obterImagem = opcoes.obterImagem || ((item) => item.image);
    const obterPreview = opcoes.obterPreview || (() => null);

    if (!itens || itens.length === 0) {
        container.innerHTML = `<div class="empty-state">${escaparHtml(mensagemVazia)}</div>`;
        return;
    }

    const htmlItens = itens.slice(0, limite).map((item, indice) => {
        const titulo = escaparHtml(obterTitulo(item));
        const textoSubtitulo = obterSubtitulo(item);
        const htmlSubtitulo = textoSubtitulo
            ? `<div class="item-subtitle" title="${escaparHtml(textoSubtitulo)}">${escaparHtml(textoSubtitulo)}</div>`
            : '';

        const urlImagem = obterImagem(item);
        const tagImagem = urlImagem
            ? `<img class="item-img" src="${escaparHtml(urlImagem)}" alt="">`
            : '<div class="item-img"></div>';

        const urlPreview = obterPreview(item);
        const htmlCapa = urlPreview
            ? `<div class="preview-cover" data-preview="${escaparHtml(urlPreview)}" title="Clique para ouvir preview (30s)">${tagImagem}</div>`
            : tagImagem;

        return `
            <div class="list-item">
                <div class="item-rank">${indice + 1}</div>
                ${htmlCapa}
                <div class="item-info">
                    <div class="item-title" title="${titulo}">${titulo}</div>
                    ${htmlSubtitulo}
                </div>
                <div class="item-count">${item.playcount} scrobbles</div>
            </div>
        `;
    }).join('');

    container.innerHTML = htmlItens;
}

export function renderizarListasVazias(idsContainers, mensagem) {
    const html = `<div class="empty-state">${escaparHtml(mensagem)}</div>`;
    for (const id of idsContainers) {
        const el = document.getElementById(id);
        if (el) el.innerHTML = html;
    }
}
