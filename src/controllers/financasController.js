import express from 'express';
import db from '../services/financasServices.js';
import { FinancialValidationError } from '../services/financasServices.js';

const routes = express.Router();

routes.post('/', async (request, response) => {
    try {
        const { tipo, categoria, valor, descricao, data, id_igreja, id_membro } = request.body;

        const financasId = await db.createFinancas(tipo, categoria, valor, descricao, data, id_igreja, id_membro ?? null);

        response.status(201).send({
            message: 'Movimentação financeira registrada com sucesso.',
            financasId,
        });
    } catch (error) {
        if (error instanceof FinancialValidationError) return response.status(400).json({ message: error.message });
        response.status(500).send('Erro interno.');
    }
});

// Recibo de dízimo/oferta: só entradas com contribuinte. O gate confere que o lançamento é da igreja do usuário.
routes.get('/recibo/:id_financas', async (request, response) => {
    try {
        const { id_financas } = request.params;
        if (!/^[1-9]\d*$/.test(id_financas)) return response.status(400).json({ message: 'Lançamento inválido.' });
        const recibo = await db.getRecibo(id_financas, request.user.id_igreja);
        if (!recibo) return response.status(404).json({ message: 'Lançamento não encontrado.' });
        if (recibo.tipo !== 'Entrada' || !recibo.contribuinte) return response.status(400).json({ message: 'Recibo só para entradas com contribuinte informado.' });
        response.status(200).json({ ...recibo, emitido_por: request.user.nome ?? null });
    } catch (error) {
        response.status(500).send('Erro interno.');
    }
});

routes.get('/:id_igreja', async (request, response) => {
    try {
        const { id_igreja } = request.params;

        const financas = await db.getFinancas(id_igreja);

        response.status(200).send(financas);
    } catch (error) {
        response.status(500).send('Erro interno.');
    }
  });
  
routes.get('/saldo/:id_igreja', async (request, response) => {
    try {
        const { id_igreja } = request.params;

        const saldo = await db.getSaldo(id_igreja);

        response.status(200).send({ saldo });
    } catch (error) {
        response.status(500).send('Erro interno.');
    }
});

routes.put('/:id_financas/:id_igreja', async (request, response) => {
    try {
        const { id_financas, id_igreja } = request.params;
        
        const { tipo, categoria, valor, descricao, data, id_membro } = request.body;

        await db.updateFinancas(id_financas, tipo, categoria, valor, descricao, data, id_igreja, id_membro);

        response.status(200).send({ message: "Movimentação atualizada com sucesso." });
    } catch (error) {
        if (error instanceof FinancialValidationError) return response.status(400).json({ message: error.message });
        response.status(500).send('Erro interno.');
    }
});

export default routes;
