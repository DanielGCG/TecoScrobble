class WorkerBase {
    constructor(nome) {
        this.nome = nome;
        this.emExecucao = false;
        this._timerEspera = null;
        this._resolverEspera = null;
        this._promessaLoop = null;
    }

    iniciar() {
        if (this.emExecucao) return;
        this.emExecucao = true;
        console.log(`[${this.nome}] Iniciado.`);
        this._promessaLoop = this.executar();
    }

    async parar() {
        if (!this.emExecucao) return;
        console.log(`[${this.nome}] Interrompendo...`);
        this.emExecucao = false;
        this.acordar();

        if (this._promessaLoop) {
            await this._promessaLoop;
            this._promessaLoop = null;
        }
        console.log(`[${this.nome}] Interrompido com segurança.`);
    }

    acordar() {
        if (this._timerEspera) {
            clearTimeout(this._timerEspera);
            this._timerEspera = null;
        }
        if (this._resolverEspera) {
            const resolver = this._resolverEspera;
            this._resolverEspera = null;
            resolver();
        }
    }

    aguardar(ms) {
        return new Promise(resolve => {
            if (!this.emExecucao) return resolve();
            this._resolverEspera = resolve;
            this._timerEspera = setTimeout(() => {
                this._timerEspera = null;
                this._resolverEspera = null;
                resolve();
            }, ms);
        });
    }
}

module.exports = WorkerBase;
