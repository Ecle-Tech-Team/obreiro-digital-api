import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFinancialLedger } from '../src/services/financasServices.js';

function database({ failAfterInsert = false, membros = {} } = {}) {
  const state = { balance: 10000n, entries: [], committed: false, rolledBack: false };
  const conn = {
    async beginTransaction() { this.backup = { balance: state.balance, entries: [...state.entries] }; },
    async commit() { state.committed = true; },
    async rollback() { state.balance = this.backup.balance; state.entries = this.backup.entries; state.rolledBack = true; },
    async end() {},
    async query(sql, values) {
      if (sql.includes('FROM saldo') && sql.includes('FOR UPDATE')) return [[{ id_saldo: 5, saldo_atual: '100.00' }]];
      if (sql.startsWith('SELECT id_igreja FROM membro')) return [[membros[values[0]] ? { id_igreja: membros[values[0]] } : undefined].filter(Boolean)];
      if (sql.startsWith('SELECT tipo, valor, id_saldo, id_membro FROM financas')) return [[{ tipo: 'Entrada', valor: '50.00', id_saldo: 5, id_membro: 7 }]];
      if (sql.startsWith('UPDATE financas')) { state.update = values; return [{ affectedRows: 1 }]; }
      if (sql.startsWith('INSERT INTO financas')) { state.entries.push(values); if (failAfterInsert) throw new Error('falha simulada'); return [{ insertId: 9 }]; }
      if (sql.startsWith('UPDATE saldo')) { state.balance = BigInt(values[0].replace('.', '')); return [{ affectedRows: 1 }]; }
      throw new Error(`Consulta inesperada: ${sql}`);
    },
  };
  return { state, connect: async () => conn };
}

test('lançamento financeiro usa saldo da igreja e confirma as duas gravações', async () => {
  const db = database();
  const ledger = createFinancialLedger(db);
  assert.equal(await ledger.createFinancas('Entrada', 'Dízimo', '10.25', 'teste', '2026-10-05', 10), 9);
  assert.equal(db.state.balance, 11025n);
  assert.equal(db.state.entries[0].at(-1), 5);
  assert.equal(db.state.entries[0][5], 10);
  assert.equal(db.state.committed, true);
});

test('falha na gravação reverte lançamento e saldo; valor negativo rejeitado', async () => {
  const db = database({ failAfterInsert: true });
  const ledger = createFinancialLedger(db);
  await assert.rejects(ledger.createFinancas('Saída', 'Dízimo', '2.00', 'teste', '2026-10-05', 10));
  assert.equal(db.state.entries.length, 0);
  assert.equal(db.state.balance, 10000n);
  assert.equal(db.state.rolledBack, true);
  await assert.rejects(ledger.createFinancas('Entrada', 'Dízimo', '-2.00', 'teste', '2026-10-05', 10));
});

test('contribuinte: só membro da própria igreja e só em entradas', async () => {
  const db = database({ membros: { 7: 10, 8: 20 } });
  const ledger = createFinancialLedger(db);
  await ledger.createFinancas('Entrada', 'Dízimo', '10.00', 'teste', '2026-10-05', 10, 7);
  assert.equal(db.state.entries[0][6], 7);
  await ledger.createFinancas('Saída', 'Dízimo', '1.00', 'teste', '2026-10-05', 10, 7);
  assert.equal(db.state.entries[1][6], null);
  await assert.rejects(ledger.createFinancas('Entrada', 'Dízimo', '1.00', 'teste', '2026-10-05', 10, 8), /não encontrado/);
  await assert.rejects(ledger.createFinancas('Entrada', 'Dízimo', '1.00', 'teste', '2026-10-05', 10, 99), /não encontrado/);
  await assert.rejects(ledger.createFinancas('Entrada', 'Dízimo', '1.00', 'teste', '2026-10-05', 10, 'abc'), /inválido/);
  assert.equal(db.state.entries.length, 2);
});

test('editar sem mandar contribuinte mantém o atual; null remove; saída remove', async () => {
  const db = database({ membros: { 7: 10 } });
  const ledger = createFinancialLedger(db);
  await ledger.updateFinancas(3, 'Entrada', 'Dízimo', '50.00', 'teste', '2026-10-05', 10);
  assert.equal(db.state.update[5], 7);
  await ledger.updateFinancas(3, 'Entrada', 'Dízimo', '50.00', 'teste', '2026-10-05', 10, null);
  assert.equal(db.state.update[5], null);
  await ledger.updateFinancas(3, 'Saída', 'Dízimo', '50.00', 'teste', '2026-10-05', 10);
  assert.equal(db.state.update[5], null);
});
