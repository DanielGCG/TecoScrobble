export async function buscarDadosPainel(parametrosFiltro, opcoes = {}) {
    const query = montarQueryPainel(parametrosFiltro);
    const resposta = await fetch(`/api/data?${query}`, { signal: opcoes.signal });

    if (!resposta.ok) {
        if (resposta.status === 401 || resposta.status === 403) {
            throw new Error('AUTH_ERROR');
        }
        throw new Error('API_ERROR');
    }

    return resposta.json();
}

function montarQueryPainel({
    modoIntervalo,
    periodo,
    dataInicio,
    dataFim,
    usuariosSelecionados,
    todosUsuariosSelecionados,
    granularidade
}) {
    const params = new URLSearchParams();

    if (modoIntervalo === 'custom') {
        if (dataInicio) {
            const inicioSeg = Math.floor(new Date(`${dataInicio}T00:00:00`).getTime() / 1000);
            if (Number.isFinite(inicioSeg)) params.set('from', String(inicioSeg));
        }
        if (dataFim) {
            const fimSeg = Math.floor(new Date(`${dataFim}T23:59:59`).getTime() / 1000);
            if (Number.isFinite(fimSeg)) params.set('to', String(fimSeg));
        }
    } else {
        params.set('period', periodo);
    }

    params.set('user', todosUsuariosSelecionados ? 'group' : usuariosSelecionados.join(','));
    params.set('granularity', granularidade);
    return params.toString();
}
