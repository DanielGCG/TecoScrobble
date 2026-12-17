function criarCacheTtl(ttlMs, limiteEntradas = 200) {
    const armazenamento = new Map();

    return {
        obter(chave) {
            const entrada = armazenamento.get(chave);
            if (!entrada) return undefined;
            if (Date.now() - entrada.criadoEm >= ttlMs) {
                armazenamento.delete(chave);
                return undefined;
            }
            return entrada.dados;
        },
        definir(chave, dados) {
            if (armazenamento.size >= limiteEntradas) {
                const chaveMaisAntiga = armazenamento.keys().next().value;
                if (chaveMaisAntiga !== undefined) armazenamento.delete(chaveMaisAntiga);
            }
            armazenamento.set(chave, { criadoEm: Date.now(), dados });
        }
    };
}

module.exports = { criarCacheTtl };
