import banco from '../repository/connection.js';
import { somarDias } from './escalasServices.js';

// Visitas entre igrejas da mesma rede (canvas: Escalas, aba Congregar).
// A igreja que vai agenda; a que recebe aceita ou sugere outra data; os membros do departamento
// dizem no app se vão. Toda consulta usa a igreja da sessão.

export class VisitaError extends Error {}

export const TRANSPORTES = Object.freeze(['carro', 'van', 'onibus']);
const MAX_OCASIAO = 100;
const MAX_SAIDA = 150;
const MAX_MENSAGEM = 300;

const texto = valor => (typeof valor === 'string' ? valor.replace(/\s+/g, ' ').trim() : '');
const isId = valor => /^[1-9]\d*$/.test(String(valor ?? ''));
const hhmm = hora => (hora == null ? null : String(hora).slice(0, 5));

function dataValida(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [a, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(a, m - 1, d));
  return dt.getUTCFullYear() === a && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function lerDataHora(body, hoje) {
  const { data, hora } = body ?? {};
  if (!dataValida(data)) throw new VisitaError('Informe a data da visita.');
  if (data < hoje) throw new VisitaError('A data da visita já passou.');
  if (typeof hora !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) throw new VisitaError('Informe o horário da visita.');
  return { data, hora };
}

function lerMensagem(valor) {
  if (valor != null && typeof valor !== 'string') throw new VisitaError('Mensagem inválida.');
  const m = (valor ?? '').trim();
  if (m.length > MAX_MENSAGEM) throw new VisitaError(`A mensagem passa de ${MAX_MENSAGEM} caracteres.`);
  return m || null;
}

// Nova visita. Igreja, departamento e líder ainda são conferidos contra a sessão ao gravar.
export function lerVisita(body, hoje) {
  const b = body ?? {};
  if (!isId(b.id_destino)) throw new VisitaError('Escolha a igreja que vai receber a visita.');
  if (!isId(b.id_departamento)) throw new VisitaError('Escolha o departamento.');
  const { data, hora } = lerDataHora(b, hoje);
  const ocasiao = texto(b.ocasiao);
  if (ocasiao.length < 2) throw new VisitaError('Informe a ocasião (ex.: Culto de jovens).');
  if (ocasiao.length > MAX_OCASIAO) throw new VisitaError(`A ocasião passa de ${MAX_OCASIAO} caracteres.`);
  if (!isId(b.id_lider)) throw new VisitaError('Escolha o líder da visita.');
  if (!TRANSPORTES.includes(b.transporte)) throw new VisitaError('Escolha o transporte.');
  const saida = texto(b.saida);
  if (saida.length > MAX_SAIDA) throw new VisitaError(`A saída passa de ${MAX_SAIDA} caracteres.`);
  return {
    id_destino: Number(b.id_destino), id_departamento: Number(b.id_departamento), data, hora, ocasiao,
    id_lider: Number(b.id_lider), transporte: b.transporte, saida: saida || null,
    pedir: b.pedir_confirmacao !== false, perguntar: b.perguntar_app !== false,
  };
}

// Outra data: sugerida pela igreja que recebe ou remarcada pela que vai.
export function lerNovaData(body, hoje) {
  return { ...lerDataHora(body, hoje), mensagem: lerMensagem(body?.mensagem) };
}

export function lerPresenca(body) {
  const acao = body?.acao;
  if (acao !== 'vai' && acao !== 'nao') throw new VisitaError('Resposta inválida.');
  return acao;
}

// Igrejas da mesma rede (a matriz e as filiais dela), menos a própria.
const REDE = `SELECT i.id_igreja, i.nome, i.endereco, i.bairro, i.cidade FROM igreja i
  JOIN igreja eu ON COALESCE(i.id_matriz, i.id_igreja) = COALESCE(eu.id_matriz, eu.id_igreja)
  WHERE eu.id_igreja = ? AND i.id_igreja <> ? ORDER BY i.id_matriz IS NOT NULL, i.nome`;

const endereco = r => [r.endereco, r.bairro, r.cidade].filter(Boolean).join(', ');

// Quem pode fazer o quê, e de qual situação para qual.
export const ACOES = Object.freeze({
  aceitar: { lado: 'id_destino', de: ['aguarda'] },
  sugerir: { lado: 'id_destino', de: ['aguarda', 'ok'] },
  'aceitar-sugestao': { lado: 'id_origem', de: ['sugerida'] },
  remarcar: { lado: 'id_origem', de: ['aguarda', 'ok', 'sugerida'] },
  cancelar: { lado: 'id_origem', de: ['aguarda', 'ok', 'sugerida'] },
});

export function createVisitas(database = banco) {
  const comConexao = async fn => {
    const conn = await database.connect();
    try { return await fn(conn); } finally { await conn.end(); }
  };

  const painel = (own, hoje) => comConexao(async conn => {
    const [[igreja]] = await conn.query('SELECT nome FROM igreja WHERE id_igreja = ?', [own]);
    if (!igreja) return null;
    const [rede] = await conn.query(REDE, [own, own]);
    const [departamentos] = await conn.query('SELECT id_departamento, nome FROM departamentos WHERE id_igreja = ? ORDER BY nome', [own]);
    const [rows] = await conn.query(`SELECT v.id_visita, v.id_origem, v.id_destino, v.id_departamento, v.dep_nome, v.data, v.hora, v.ocasiao, v.id_lider, m.nome AS lider,
        v.transporte, v.saida, v.status, v.sug_data, v.sug_hora, v.mensagem, v.mensagem_de,
        o.nome AS origem_nome, d.nome AS destino_nome, d.endereco, d.bairro, d.cidade,
        (SELECT COUNT(*) FROM visita_participante p WHERE p.id_visita = v.id_visita AND p.status = 'vai') AS vao,
        (SELECT COUNT(*) FROM visita_participante p WHERE p.id_visita = v.id_visita AND p.status = 'nao') AS nao,
        (SELECT COUNT(*) FROM visita_participante p WHERE p.id_visita = v.id_visita AND p.status = 'sem') AS sem
      FROM visita v JOIN igreja o ON o.id_igreja = v.id_origem JOIN igreja d ON d.id_igreja = v.id_destino
      LEFT JOIN membro m ON m.id_membro = v.id_lider
      WHERE ((v.id_origem = ? AND v.status <> 'cancelada') OR v.id_destino = ?) AND GREATEST(v.data, COALESCE(v.sug_data, v.data)) >= ?
      ORDER BY v.data, v.hora, v.id_visita`, [own, own, hoje]);
    const nossas = rows.filter(v => v.id_origem === own).map(v => v.id_visita);
    const [parts] = nossas.length
      ? await conn.query(`SELECT p.id_part, p.id_visita, p.id_membro, m.nome, m.numero AS celular, p.status FROM visita_participante p
          JOIN membro m ON m.id_membro = p.id_membro WHERE p.id_visita IN (?) ORDER BY m.nome`, [nossas])
      : [[]];
    const visitas = rows.map(v => {
      const vai = v.id_origem === own;
      return {
        id_visita: v.id_visita, dir: vai ? 'vai' : 'vem', outra: vai ? v.destino_nome : v.origem_nome,
        id_departamento: vai ? v.id_departamento : null, dep_nome: v.dep_nome, data: v.data, hora: hhmm(v.hora), ocasiao: v.ocasiao, lider: v.lider ?? null,
        transporte: v.transporte, saida: v.saida, status: v.status, sug_data: v.sug_data, sug_hora: hhmm(v.sug_hora),
        mensagem: v.mensagem, mensagem_de: v.mensagem_de, endereco: endereco(v),
        vao: Number(v.vao), nao: Number(v.nao), sem: Number(v.sem),
        // A igreja que recebe vê só quantos vêm, não quem.
        participantes: vai ? parts.filter(p => p.id_visita === v.id_visita).map(({ id_visita, ...p }) => p) : undefined,
      };
    });
    return { igreja: igreja.nome, rede: rede.map(r => ({ id_igreja: r.id_igreja, nome: r.nome })), departamentos, visitas };
  });

  const criar = (user, dados) => comConexao(async conn => {
    const own = Number(user.id_igreja);
    try {
      await conn.beginTransaction();
      const [rede] = await conn.query(REDE, [own, own]);
      if (!rede.some(r => r.id_igreja === dados.id_destino)) throw new VisitaError('Essa igreja não é da sua rede.');
      const [[dep]] = await conn.query('SELECT nome FROM departamentos WHERE id_departamento = ? AND id_igreja = ?', [dados.id_departamento, own]);
      if (!dep) throw new VisitaError('Departamento não encontrado nesta igreja.');
      const [[lider]] = await conn.query('SELECT id_membro FROM membro WHERE id_membro = ? AND id_igreja = ?', [dados.id_lider, own]);
      if (!lider) throw new VisitaError('Líder não encontrado nesta igreja.');
      const [res] = await conn.query(`INSERT INTO visita (id_origem, id_destino, id_departamento, dep_nome, data, hora, ocasiao, id_lider, transporte, saida, status, id_user, criado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
        [own, dados.id_destino, dados.id_departamento, dep.nome, dados.data, dados.hora, dados.ocasiao, dados.id_lider, dados.transporte, dados.saida, dados.pedir ? 'aguarda' : 'ok', user.id_user]);
      const id = res.insertId;
      if (dados.perguntar) {
        await conn.query(`INSERT IGNORE INTO visita_participante (id_visita, id_membro)
          SELECT ?, id_membro FROM membro WHERE id_departamento = ? AND id_igreja = ?`, [id, dados.id_departamento, own]);
      }
      // O líder vai: entra na lista já confirmado.
      await conn.query(`INSERT INTO visita_participante (id_visita, id_membro, status, respondido_em) VALUES (?, ?, 'vai', UTC_TIMESTAMP())
        ON DUPLICATE KEY UPDATE status = 'vai', respondido_em = UTC_TIMESTAMP()`, [id, dados.id_lider]);
      await conn.commit();
      return { id_visita: id };
    } catch (error) {
      await conn.rollback().catch(() => {});
      throw error;
    }
  });

  // Muda a situação só se a visita for do lado certo (quem vai ou quem recebe) e estiver na situação esperada.
  const mudar = (own, id, acao, dados = {}) => comConexao(async conn => {
    const regra = ACOES[acao];
    if (!regra) throw new VisitaError('Ação inválida.');
    const SETS = {
      aceitar: ["status = 'ok', mensagem = NULL, mensagem_de = NULL", []],
      sugerir: ["status = 'sugerida', sug_data = ?, sug_hora = ?, mensagem = ?, mensagem_de = 'destino'", [dados.data, dados.hora, dados.mensagem]],
      'aceitar-sugestao': ["status = 'ok', data = sug_data, hora = sug_hora, sug_data = NULL, sug_hora = NULL, mensagem = NULL, mensagem_de = NULL", []],
      remarcar: ["status = 'aguarda', data = ?, hora = ?, sug_data = NULL, sug_hora = NULL, mensagem = ?, mensagem_de = 'origem'", [dados.data, dados.hora, dados.mensagem]],
      cancelar: ["status = 'cancelada'", []],
    };
    const [set, valores] = SETS[acao];
    const [res] = await conn.query(`UPDATE visita SET ${set} WHERE id_visita = ? AND ${regra.lado} = ? AND status IN (?)`, [...valores, id, own, regra.de]);
    return res.affectedRows === 1;
  });

  // Membros ligados ao usuário: mesmo código de membro, na mesma igreja.
  const MEUS = 'SELECT m.id_membro FROM membro m JOIN user u ON u.cod_membro = m.cod_membro AND u.id_igreja = m.id_igreja WHERE u.id_user = ?';

  // Visitas em que o obreiro foi perguntado se vai.
  const minhas = (user, hoje) => comConexao(async conn => {
    const [rows] = await conn.query(`SELECT p.id_part, p.status, v.dep_nome, v.data, v.hora, v.ocasiao, v.transporte, v.saida, d.nome AS destino
      FROM visita_participante p JOIN visita v ON v.id_visita = p.id_visita JOIN igreja d ON d.id_igreja = v.id_destino
      WHERE v.id_origem = ? AND v.status <> 'cancelada' AND v.data >= ? AND p.id_membro IN (${MEUS})
      ORDER BY v.data, v.hora`, [user.id_igreja, hoje, user.id_user]);
    return rows.map(r => ({ ...r, hora: hhmm(r.hora), responder_ate: somarDias(r.data, -3) }));
  });

  const responder = (user, id_part, acao, hoje) => comConexao(async conn => {
    const [res] = await conn.query(`UPDATE visita_participante p JOIN visita v ON v.id_visita = p.id_visita
      SET p.status = ?, p.respondido_em = UTC_TIMESTAMP()
      WHERE p.id_part = ? AND v.id_origem = ? AND v.status <> 'cancelada' AND v.data >= ? AND p.id_membro IN (${MEUS})`,
      [acao, id_part, user.id_igreja, hoje, user.id_user]);
    return res.affectedRows === 1 ? { id_part: Number(id_part), status: acao } : null;
  });

  return { painel, criar, mudar, minhas, responder };
}

export default createVisitas();
