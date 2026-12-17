let audioAtual = null;
let elementoTocando = null;

export function iniciarPreviewAudio() {
    document.addEventListener('click', (evento) => {
        const gatilho = evento.target.closest('.preview-cover[data-preview]');
        if (gatilho) alternarPreview(gatilho);
    });
}

export function pararPreview() {
    if (audioAtual) {
        audioAtual.pause();
        audioAtual = null;
    }
    if (elementoTocando) {
        elementoTocando.classList.remove('is-playing');
        elementoTocando = null;
    }
}

function alternarPreview(elemento) {
    const url = elemento?.dataset?.preview;
    if (!url) return;

    if (elementoTocando === elemento && audioAtual && !audioAtual.paused) {
        pararPreview();
        return;
    }

    pararPreview();
    audioAtual = new Audio(url);
    audioAtual.volume = 0.1;
    elementoTocando = elemento;
    elemento.classList.add('is-playing');
    audioAtual.addEventListener('ended', pararPreview);
    audioAtual.play().catch(pararPreview);
}
