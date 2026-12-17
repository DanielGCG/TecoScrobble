import { escaparHtml, formatarDataInputLocal } from '../util/formatacao.js';

const DIAS_POR_PERIODO = {
    '24h': 1,
    '7day': 7,
    '1month': 30,
    '3month': 90,
    '6month': 180,
    '12month': 365
};

export function criarControladorFiltros({ aoAplicar }) {
    const estado = {
        modoIntervalo: 'preset',
        periodo: '7day',
        dataInicio: '',
        dataFim: '',
        granularidade: 'auto',
        usuariosAtivos: [],
        usuariosSelecionados: new Set(),
        usuariosInicializados: false
    };

    const inputInicio = document.getElementById('startDate');
    const inputFim = document.getElementById('endDate');
    const containerPresets = document.getElementById('periodPresets');
    const containerUsuarios = document.getElementById('userCheckboxes');
    const badgeUsuarios = document.getElementById('userCountBadge');
    const selectGranularidade = document.getElementById('granularitySelect');
    const botaoAtualizar = document.getElementById('btnRefresh');

    vincularEventos();

    return { popularUsuarios, obterParametros };

    function popularUsuarios(usuariosAtivos) {
        if (!usuariosAtivos || estado.usuariosInicializados) return;
        estado.usuariosAtivos = usuariosAtivos;
        estado.usuariosSelecionados = new Set(usuariosAtivos);
        estado.usuariosInicializados = true;

        if (usuariosAtivos.length === 0) {
            containerUsuarios.innerHTML = '<span class="empty-inline">Nenhum usuário encontrado.</span>';
            atualizarBadgeUsuarios();
            return;
        }

        containerUsuarios.innerHTML = usuariosAtivos.map(usuario => {
            const seguro = escaparHtml(usuario);
            return `
                <label class="user-chip is-checked">
                    <input type="checkbox" value="${seguro}" checked>
                    <span>${seguro}</span>
                </label>
            `;
        }).join('');
        atualizarBadgeUsuarios();
    }

    function obterParametros() {
        return {
            modoIntervalo: estado.modoIntervalo,
            periodo: estado.periodo,
            dataInicio: estado.dataInicio,
            dataFim: estado.dataFim,
            granularidade: estado.granularidade,
            usuariosSelecionados: Array.from(estado.usuariosSelecionados),
            todosUsuariosSelecionados: !estado.usuariosInicializados
                || estado.usuariosSelecionados.size === estado.usuariosAtivos.length,
            nenhumUsuarioSelecionado: estado.usuariosInicializados && estado.usuariosSelecionados.size === 0
        };
    }

    function vincularEventos() {
        sincronizarDatasParaPreset(estado.periodo);

        containerPresets.addEventListener('click', (evento) => {
            const botao = evento.target.closest('.preset-btn[data-period]');
            if (botao) selecionarPreset(botao.dataset.period);
        });

        inputInicio.addEventListener('change', aoAlterarDataManual);
        inputFim.addEventListener('change', aoAlterarDataManual);

        const aoPressionarEnter = (evento) => {
            if (evento.key === 'Enter') {
                aoAlterarDataManual();
                dispararAplicacao();
            }
        };
        inputInicio.addEventListener('keydown', aoPressionarEnter);
        inputFim.addEventListener('keydown', aoPressionarEnter);

        botaoAtualizar.addEventListener('click', dispararAplicacao);

        document.getElementById('btnSelectAllUsers').addEventListener('click', () => {
            estado.usuariosSelecionados = new Set(estado.usuariosAtivos);
            sincronizarCheckboxesUsuarios();
            definirPendente(true);
        });

        document.getElementById('btnClearUsers').addEventListener('click', () => {
            estado.usuariosSelecionados.clear();
            sincronizarCheckboxesUsuarios();
            definirPendente(true);
        });

        containerUsuarios.addEventListener('change', (evento) => {
            const checkbox = evento.target.closest('input[type="checkbox"]');
            if (!checkbox) return;
            if (checkbox.checked) estado.usuariosSelecionados.add(checkbox.value);
            else estado.usuariosSelecionados.delete(checkbox.value);

            checkbox.closest('.user-chip')?.classList.toggle('is-checked', checkbox.checked);
            atualizarBadgeUsuarios();
            definirPendente(true);
        });

        selectGranularidade.addEventListener('change', (evento) => {
            estado.granularidade = evento.target.value;
            dispararAplicacao();
        });
    }

    function selecionarPreset(periodo) {
        estado.modoIntervalo = 'preset';
        estado.periodo = periodo;
        containerPresets.querySelectorAll('.preset-btn').forEach(btn => {
            btn.classList.toggle('is-active', btn.dataset.period === periodo);
        });
        sincronizarDatasParaPreset(periodo);
        definirPendente(true);
    }

    function aoAlterarDataManual() {
        const inicio = inputInicio.value;
        const fim = inputFim.value;
        if (!inicio && !fim) {
            selecionarPreset('overall');
            return;
        }
        estado.modoIntervalo = 'custom';
        estado.dataInicio = inicio;
        estado.dataFim = fim;
        containerPresets.querySelectorAll('.preset-btn').forEach(btn => btn.classList.remove('is-active'));
        definirPendente(true);
    }

    function sincronizarDatasParaPreset(periodo) {
        const agora = new Date();
        const hoje = formatarDataInputLocal(agora);

        if (periodo === 'overall') {
            inputInicio.value = '';
            inputFim.value = hoje;
        } else {
            const dias = DIAS_POR_PERIODO[periodo] || 7;
            inputInicio.value = formatarDataInputLocal(new Date(agora.getTime() - dias * 86400 * 1000));
            inputFim.value = hoje;
        }
        estado.dataInicio = inputInicio.value;
        estado.dataFim = inputFim.value;
    }

    function sincronizarCheckboxesUsuarios() {
        containerUsuarios.querySelectorAll('.user-chip').forEach(label => {
            const input = label.querySelector('input[type="checkbox"]');
            if (!input) return;
            const marcado = estado.usuariosSelecionados.has(input.value);
            input.checked = marcado;
            label.classList.toggle('is-checked', marcado);
        });
        atualizarBadgeUsuarios();
    }

    function atualizarBadgeUsuarios() {
        const total = estado.usuariosAtivos.length;
        const selecionados = estado.usuariosSelecionados.size;
        if (total === 0 || selecionados === total) badgeUsuarios.textContent = '(Todos)';
        else if (selecionados === 0) badgeUsuarios.textContent = '(Nenhum)';
        else badgeUsuarios.textContent = `(${selecionados} de ${total})`;
    }

    function definirPendente(pendente) {
        botaoAtualizar.classList.toggle('has-pending', pendente);
    }

    function dispararAplicacao() {
        definirPendente(false);
        aoAplicar();
    }
}
