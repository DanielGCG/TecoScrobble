class WorkerBase {
    constructor(nome) {
        this.nome = nome;
        this.emExecucao = false;
        this.pausado = false;
        this._esperas = new Set();
        this._pausas = new Set();
        this._loop = null;
    }

    iniciar() {
        if (this.emExecucao) return;
        this.emExecucao = true;
        this.pausado = false;
        console.log(`[${this.nome}] Iniciado.`);
        this._loop = this.executar();
    }

    pausar() {
        if (!this.emExecucao || this.pausado) return false;
        this.pausado = true;
        this.acordar();
        console.log(`[${this.nome}] Pausado.`);
        return true;
    }

    retomar() {
        if (!this.emExecucao || !this.pausado) return false;
        this.pausado = false;
        this._liberar(this._pausas);
        this.acordar();
        console.log(`[${this.nome}] Retomado.`);
        return true;
    }

    async parar() {
        if (!this.emExecucao) return;
        this.emExecucao = false;
        this.pausado = false;
        this._liberar(this._pausas);
        this.acordar();
        await this._loop;
        this._loop = null;
        console.log(`[${this.nome}] Interrompido.`);
    }

    podeExecutar() { return this.emExecucao && !this.pausado; }
    obterEstado() { return { nome: this.nome, estado: !this.emExecucao ? 'parado' : this.pausado ? 'pausado' : 'rodando' }; }
    acordar() { this._liberar(this._esperas, true); }

    async aguardarSePausado() {
        while (this.emExecucao && this.pausado) await new Promise(r => this._pausas.add({ resolve: r }));
        return this.emExecucao;
    }

    aguardar(ms) {
        if (!this.podeExecutar() || ms <= 0) return Promise.resolve();
        return new Promise((resolve) => {
            const item = { resolve, timer: setTimeout(() => { this._esperas.delete(item); resolve(); }, ms) };
            this._esperas.add(item);
        });
    }

    _liberar(conjunto, limparTimer = false) {
        for (const item of Array.from(conjunto)) {
            if (limparTimer && item.timer) clearTimeout(item.timer);
            conjunto.delete(item);
            item.resolve();
        }
    }
}

module.exports = WorkerBase;
