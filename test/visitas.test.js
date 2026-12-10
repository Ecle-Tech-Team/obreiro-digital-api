import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVisitas, lerNovaData, lerPresenca, lerVisita, VisitaError } from '../src/services/visitasServices.js';

const HOJE = '2026-12-10';
const base = { id_destino: '2', id_departamento: 1, data: '2026-12-19', hora: '19:30', ocasiao: ' Culto  de jovens ', id_lider: 4, transporte: 'van', saida: ' da Sede às 18h30 ' };

test('lerVisita: valida igreja, departamento, data, ocasião, líder e transporte', () => {
  const ok = lerVisita(base, HOJE);
  assert.equal(ok.ocasiao, 'Culto de jovens');
  assert.equal(ok.saida, 'da Sede às 18h30');
  assert.equal(ok.id_destino, 2);
  assert.equal(ok.pedir, true);
  assert.equal(ok.perguntar, true);
  assert.equal(lerVisita({ ...base, pedir_confirmacao: false, perguntar_app: false }, HOJE).pedir, false);
  assert.equal(lerVisita({ ...base, saida: '' }, HOJE).saida, null);
  assert.throws(() => lerVisita({ ...base, id_destino: '' }, HOJE), /igreja/);
  assert.throws(() => lerVisita({ ...base, id_departamento: 0 }, HOJE), /departamento/);
  assert.throws(() => lerVisita({ ...base, data: '2026-12-09' }, HOJE), /já passou/);
  assert.throws(() => lerVisita({ ...base, hora: '7h' }, HOJE), /horário/);
  assert.throws(() => lerVisita({ ...base, ocasiao: 'x' }, HOJE), /ocasião/);
  assert.throws(() => lerVisita({ ...base, id_lider: null }, HOJE), /líder/);
  assert.throws(() => lerVisita({ ...base, transporte: 'aviao' }, HOJE), VisitaError);
});

test('lerNovaData e lerPresenca', () => {
  assert.deepEqual(lerNovaData({ data: '2027-01-16', hora: '19:00', mensagem: '  Pode ser em janeiro? ' }, HOJE), { data: '2027-01-16', hora: '19:00', mensagem: 'Pode ser em janeiro?' });
  assert.equal(lerNovaData({ data: '2027-01-16', hora: '19:00' }, HOJE).mensagem, null);
  assert.throws(() => lerNovaData({ data: '2027-01-16', hora: '19:00', mensagem: 'x'.repeat(301) }, HOJE), /300/);
  assert.equal(lerPresenca({ acao: 'nao' }), 'nao');
  assert.throws(() => lerPresenca({ acao: 'talvez' }), VisitaError);
});

function fakeDb(respostas) {
  const sqls = [];
  const conn = {
    query: async (sql, v) => {
      sqls.push([sql.replace(/\s+/g, ' ').trim(), v]);
      for (const [inicio, r] of respostas) if (sqls.at(-1)[0].startsWith(inicio)) return typeof r === 'function' ? r(v) : r;
      return [{ affectedRows: 1, insertId: 50 }];
    },
    beginTransaction: async () => sqls.push(['BEGIN']), commit: async () => sqls.push(['COMMIT']), rollback: async () => sqls.push(['ROLLBACK']),
    end: async () => {},
  };
  return { db: { connect: async () => conn }, sqls };
}

const REDE = 'SELECT i.id_igreja, i.nome';

test('criar: só igreja da rede, departamento e líder da própria igreja; pergunta ao departamento', async () => {
  const fora = fakeDb([[REDE, [[{ id_igreja: 3 }]]]]);
  await assert.rejects(createVisitas(fora.db).criar({ id_igreja: 1, id_user: 9 }, lerVisita(base, HOJE)), /rede/);
  assert.equal(fora.sqls.at(-1)[0], 'ROLLBACK');

  const semDep = fakeDb([[REDE, [[{ id_igreja: 2 }]]], ['SELECT nome FROM departamentos', [[]]]]);
  await assert.rejects(createVisitas(semDep.db).criar({ id_igreja: 1, id_user: 9 }, lerVisita(base, HOJE)), /Departamento/);

  const ok = fakeDb([[REDE, [[{ id_igreja: 2 }]]], ['SELECT nome FROM departamentos', [[{ nome: 'Jovens' }]]], ['SELECT id_membro FROM membro', [[{ id_membro: 4 }]]]]);
  assert.deepEqual(await createVisitas(ok.db).criar({ id_igreja: 1, id_user: 9 }, lerVisita(base, HOJE)), { id_visita: 50 });
  const insert = ok.sqls.find(([s]) => s.startsWith('INSERT INTO visita ('));
  assert.equal(insert[1][3], 'Jovens');
  assert.equal(insert[1][10], 'aguarda');
  assert.ok(ok.sqls.some(([s]) => s.startsWith('INSERT IGNORE INTO visita_participante')));
  assert.equal(ok.sqls.at(-1)[0], 'COMMIT');

  const sem = fakeDb([[REDE, [[{ id_igreja: 2 }]]], ['SELECT nome FROM departamentos', [[{ nome: 'Jovens' }]]], ['SELECT id_membro FROM membro', [[{ id_membro: 4 }]]]]);
  await createVisitas(sem.db).criar({ id_igreja: 1, id_user: 9 }, lerVisita({ ...base, pedir_confirmacao: false, perguntar_app: false }, HOJE));
  assert.equal(sem.sqls.find(([s]) => s.startsWith('INSERT INTO visita ('))[1][10], 'ok');
  assert.ok(!sem.sqls.some(([s]) => s.startsWith('INSERT IGNORE')));
});

test('mudar: cada ação só do lado certo e da situação certa', async () => {
  const { db, sqls } = fakeDb([['UPDATE visita', [{ affectedRows: 1 }]]]);
  const v = createVisitas(db);
  assert.equal(await v.mudar(2, 7, 'aceitar'), true);
  assert.match(sqls.at(-1)[0], /id_destino = \? AND status IN \(\?\)$/);
  assert.deepEqual(sqls.at(-1)[1], [7, 2, ['aguarda']]);
  await v.mudar(1, 7, 'cancelar');
  assert.match(sqls.at(-1)[0], /id_origem = \?/);
  await v.mudar(2, 7, 'sugerir', { data: '2027-01-16', hora: '19:00', mensagem: 'oi' });
  assert.deepEqual(sqls.at(-1)[1], ['2027-01-16', '19:00', 'oi', 7, 2, ['aguarda', 'ok']]);
  await assert.rejects(v.mudar(1, 7, 'apagar'), VisitaError);

  const nada = fakeDb([['UPDATE visita', [{ affectedRows: 0 }]]]);
  assert.equal(await createVisitas(nada.db).mudar(3, 7, 'aceitar'), false);
});

test('responder: só a linha do membro ligado ao usuário, de visita da própria igreja', async () => {
  const { db, sqls } = fakeDb([['UPDATE visita_participante', [{ affectedRows: 0 }]]]);
  assert.equal(await createVisitas(db).responder({ id_user: 4, id_igreja: 1 }, 9, 'vai', HOJE), null);
  assert.deepEqual(sqls[0][1], ['vai', 9, 1, HOJE, 4]);
  assert.match(sqls[0][0], /u\.id_user = \?/);
});
