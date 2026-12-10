import express from 'express';
import db from '../services/visitantesServices.js';
import securityRepository from '../repository/securityRepository.js';
import auditoria from '../services/auditoriaServices.js';
import { ConsentimentoError, lerConsentimento } from '../helpers/consentimento.js';

const routes = express.Router();

routes.post('/', async (request, response) => {
    try{
        const{nome, cristao, data_visita, congregacao, ministerio, convidado_por, id_igreja}=request.body;

        const consentimento = lerConsentimento(request.body, { obrigatorio: true });

        await db.createVisitante(nome, cristao, data_visita, congregacao, ministerio, convidado_por, id_igreja, consentimento);

        response.status(201).send({message: "Cadastro realizado com sucesso."})

    } catch (error) {
        if (error instanceof ConsentimentoError) return response.status(400).json({ message: error.message });
        response.status(500).send('Erro interno.');
    }
});

routes.get('/igreja', async (request, response) => {
    try {
        const igrejas = await securityRepository.listVisibleChurches(request.user);
        response.status(200).send(igrejas);
    } catch (error) {
        response.status(500).send('Erro interno.');
        console.log(error)
    }
});

routes.get('/membros', async (request, response) => {
    try{
        const membros = await db.selectMembros(request.user.id_igreja);

        response.status(201).send(membros);
    } catch (error) {
        response.status(500).send('Erro interno.')
    }
});

routes.get('/:id_igreja', async (request, response) => {
    try{
        const { id_igreja } = request.params;

        const visitante = await db.selectVisitantes(id_igreja);

        if (visitante) {
            response.status(200).send(visitante);
        } else {
            response.status(404).send("Visitante não encontrado!");
        }
    } catch (error){
        response.status(500).send('Erro interno.');
    }
});

routes.get('/count/:id_igreja', async (request, response) => {
    try {
        const { id_igreja } = request.params;

        const totalVisitantes = await db.countVisitantes(id_igreja);

        response.status(200).json(totalVisitantes);
    } catch (error) {
        response.status(500).json({ error: 'Erro interno.' });
    }
});

// Exclui o visitante (direito de exclusão). O gate confere que é da igreja do usuário.
routes.delete('/:id_visitante', async (request, response) => {
    const id = Number(request.params.id_visitante);
    if (!Number.isInteger(id) || id < 1) return response.status(400).json({ message: 'Visitante inválido.' });
    try {
        if (!await db.deleteVisitante(id, request.user.id_igreja)) return response.status(404).json({ message: 'Visitante não encontrado.' });
        await auditoria.registrar({ id_igreja: request.user.id_igreja, id_user: request.user.id_user, acao: 'visitante.excluir', alvo_id: id });
        response.status(200).json({ message: 'Visitante removido.' });
    } catch (error) {
        response.status(500).json({ message: 'Erro interno.' });
    }
});

export default routes;
