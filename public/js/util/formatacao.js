const MESES_CURTOS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

export function escaparHtml(valor) {
    return String(valor ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function formatarDataInputLocal(data) {
    const ano = data.getFullYear();
    const mes = String(data.getMonth() + 1).padStart(2, '0');
    const dia = String(data.getDate()).padStart(2, '0');
    return `${ano}-${mes}-${dia}`;
}

export function hexParaRgba(hex, opacidade) {
    const limpo = hex.replace('#', '');
    const r = parseInt(limpo.slice(0, 2), 16);
    const g = parseInt(limpo.slice(2, 4), 16);
    const b = parseInt(limpo.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${opacidade})`;
}

export function formatarRotuloIntervalo(bucket, granularidade) {
    if (!bucket) return '';
    if (granularidade === 'month') {
        const [ano, mes] = bucket.split('-');
        const indiceMes = Math.max(0, Math.min(11, parseInt(mes, 10) - 1));
        return `${MESES_CURTOS[indiceMes]}/${ano.slice(2)}`;
    }
    const [, mes, dia] = bucket.split('-');
    return granularidade === 'week' ? `Sem ${dia}/${mes}` : `${dia}/${mes}`;
}
