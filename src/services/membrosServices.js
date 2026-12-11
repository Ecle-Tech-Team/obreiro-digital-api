import banco from '../repository/connection.js';
import { garantirLimite, matrizDe } from './limitesServices.js';
import { virarMembro } from './acompanhamentoServices.js';
import { sincronizarMembro } from './visitasServices.js';
import { hojeBrasilia } from '../helpers/consentimento.js';

// vinculo: quando o membro vem de um visitante ({ id_visitante, id_user, autor, hoje }), o visitante passa a "Virou membro".
async function createMembro(cod_membro, nome, numero, birth, novo_convertido, id_departamento, id_igreja, consentimento = null, responsavel = null, vinculo = null) {

    const sql = "INSERT INTO membro(cod_membro, nome, numero, birth, novo_convertido, id_departamento, id_igreja, responsavel, consentimento_em, consentimento_forma) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";

    const values = [cod_membro, nome, numero, birth, novo_convertido, id_departamento, id_igreja, responsavel ?? null, consentimento?.em ?? null, consentimento?.forma ?? null];

    // Respeita o limite de membros do plano (contado na rede toda) na mesma transação do cadastro.
    const conn = await banco.connect();
    try {
        await conn.beginTransaction();
        const id_matriz = await matrizDe(conn, id_igreja);
        if (id_matriz) await garantirLimite(conn, id_matriz, 'membro');
        const [res] = await conn.query(sql, values);
        if (vinculo) await virarMembro(conn, { ...vinculo, id_igreja, id_membro: res.insertId });
        if (id_departamento) await sincronizarMembro(conn, res.insertId, id_igreja, hojeBrasilia());
        await conn.commit();
        return res.insertId;
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally { await conn.end(); }
}

async function selectDepartamentos(id_igreja) {
    const sql = "SELECT * FROM departamentos WHERE id_igreja = ?"

    const conn = await banco.connect();
  try {
    const [rows] = await conn.query(sql, [id_igreja]);


    return rows;

  } finally { await conn.end(); }
}

async function countMembros(id_igreja) {
    const sql = "SELECT COUNT(*) as total FROM membro WHERE id_igreja = ?";

    const conn = await banco.connect();

    try {
        const [rows] = await conn.query(sql, [id_igreja]);
        return rows[0].total;
    } catch (error) {
        throw error;
    } finally {
        await conn.end();
    }
}

// consentimento/responsavel undefined = mantém o que está gravado (clientes antigos não mandam os campos).
async function updateMembro(id_membro, cod_membro, nome, numero, birth, novo_convertido, id_departamento, id_igreja, consentimento, responsavel) {
    const campos = ['cod_membro = ?', 'nome = ?', 'numero = ?', 'birth = ?', 'novo_convertido = ?', 'id_departamento = ?'];
    const valores = [cod_membro, nome, numero, birth, novo_convertido, id_departamento];
    if (consentimento !== undefined) { campos.push('consentimento_em = ?', 'consentimento_forma = ?'); valores.push(consentimento?.em ?? null, consentimento?.forma ?? null); }
    if (responsavel !== undefined) { campos.push('responsavel = ?'); valores.push(responsavel); }
    const sql = `UPDATE membro SET ${campos.join(', ')} WHERE id_membro = ? AND id_igreja = ?`;
    const values = [...valores, id_membro, id_igreja];

    // As visitas futuras acompanham o departamento novo, na mesma transação.
    const conn = await banco.connect();
    try {
        await conn.beginTransaction();
        const [result] = await conn.query(sql, values);
        if (result.affectedRows !== 1) throw new Error('Membro não encontrado.');
        await sincronizarMembro(conn, id_membro, id_igreja, hojeBrasilia());
        await conn.commit();
    } catch (error) {
        await conn.rollback().catch(() => {});
        throw error;
    } finally { await conn.end(); }
}

// Aniversariantes de um mês (1 a 12) na igreja, em ordem de dia. A data vai como texto
// (AAAA-MM-DD): DATE não tem fuso, e um Date em UTC mostraria o dia anterior no Brasil.
async function selectAniversariantes(id_igreja, mes) {
    const sql = `SELECT m.id_membro, m.nome, m.numero, DATE_FORMAT(m.birth, '%Y-%m-%d') AS birth, d.nome AS departamento
                 FROM membro m LEFT JOIN departamentos d ON d.id_departamento = m.id_departamento
                 WHERE m.id_igreja = ? AND MONTH(m.birth) = ?
                 ORDER BY DAY(m.birth), m.nome`;
    const conn = await banco.connect();
    try { const [rows] = await conn.query(sql, [id_igreja, mes]); return rows; }
    finally { await conn.end(); }
}

// Dados da carteirinha: membro, departamento, igreja e o pastor responsável (o Pastor Matriz,
// se houver, senão o primeiro pastor cadastrado na igreja do membro).
async function selectCarteirinha(id_membro, id_igreja) {
    const sql = `SELECT m.id_membro, m.nome, m.cod_membro, DATE_FORMAT(m.birth, '%Y-%m-%d') AS birth,
                        d.nome AS departamento, i.nome AS igreja,
                        (SELECT u.nome FROM user u WHERE u.id_igreja = m.id_igreja AND u.cargo IN ('Pastor', 'Pastor Matriz')
                          ORDER BY u.cargo = 'Pastor Matriz' DESC, u.id_user LIMIT 1) AS pastor
                 FROM membro m
                 JOIN igreja i ON i.id_igreja = m.id_igreja
                 LEFT JOIN departamentos d ON d.id_departamento = m.id_departamento
                 WHERE m.id_membro = ? AND m.id_igreja = ?`;
    const conn = await banco.connect();
    try { const [rows] = await conn.query(sql, [id_membro, id_igreja]); return rows[0] ?? null; }
    finally { await conn.end(); }
}

async function selectMembro(id_igreja) {
    const sql = "SELECT * FROM membro WHERE id_igreja = ?";

    const conn = await banco.connect();
    try {
        const [rows] = await conn.query(sql, [id_igreja]);
        return rows;
    } catch (error) {
        console.error('Erro na query:', error);
        throw error;
    } finally {
        await conn.end();
    }
}

async function getIgrejas() {
    const sql = "SELECT * FROM igreja";

    const conn = await banco.connect();

    try {
        const [rows] = await conn.query(sql);
        return rows;
    } catch (error) {
        throw error;
    } finally {
        await conn.end();
    }
}

async function selectMembroOnly(id_membro) {
    const sql = "SELECT m.id_membro, m.cod_membro, m.nome, m.numero, m.birth, m.novo_convertido, m.id_departamento, d.nome AS nome_departamento FROM membro AS m JOIN departamentos AS d ON m.id_departamento = d.id_departamento WHERE m.id_membro = ?";

    const conn = await banco.connect();

    try {
        const [rows] = await conn.query(sql, [id_membro]);

        if (rows.length > 0) {
            return rows[0];
        } else {
            return false;
        }
    } catch (error) {
        throw error;
    } finally {
        await conn.end();
    }
}

async function selectMembrosPorMatriz(id_matriz) {
  const sql = `
   SELECT * FROM membro
    WHERE id_igreja = ?
    OR id_igreja IN (
      SELECT id_igreja FROM igreja WHERE id_matriz = ?
    )
  `;

  const conn = await banco.connect();
  try {
    const [rows] = await conn.query(sql, [id_matriz, id_matriz]);
    return rows;
  } catch (error) {
    throw error;
  } finally {
    await conn.end();
  }
}

// Tudo o que a igreja guarda sobre o membro, para atender ao pedido de acesso/portabilidade (LGPD art. 18).
async function exportarDados(id_membro, id_igreja) {
    const conn = await banco.connect();
    try {
        const [[membro]] = await conn.query(`SELECT m.cod_membro, m.nome, m.numero, DATE_FORMAT(m.birth, '%Y-%m-%d') AS birth, m.novo_convertido, d.nome AS departamento,
              m.responsavel, DATE_FORMAT(m.consentimento_em, '%Y-%m-%d') AS consentimento_em, m.consentimento_forma, i.nome AS igreja
            FROM membro m JOIN igreja i ON i.id_igreja = m.id_igreja LEFT JOIN departamentos d ON d.id_departamento = m.id_departamento
            WHERE m.id_membro = ? AND m.id_igreja = ?`, [id_membro, id_igreja]);
        if (!membro) return null;
        const [contribuicoes] = await conn.query(`SELECT DATE_FORMAT(data, '%Y-%m-%d') AS data, categoria, valor, descricao FROM financas
            WHERE id_membro = ? AND id_igreja = ? AND tipo = 'Entrada' ORDER BY data, id_financas`, [id_membro, id_igreja]);
        const [visitantes] = await conn.query(`SELECT nome, DATE_FORMAT(data_visita, '%Y-%m-%d') AS data_visita FROM visitante
            WHERE id_membro = ? AND id_igreja = ? ORDER BY data_visita`, [id_membro, id_igreja]);
        const [informes] = await conn.query(`SELECT ano, DATE_FORMAT(enviado_em, '%Y-%m-%dT%H:%i:%sZ') AS enviado_em, total FROM informe_envio
            WHERE id_membro = ? AND id_igreja = ? ORDER BY ano`, [id_membro, id_igreja]);
        return { membro, contribuicoes, visitantes_convidados: visitantes, informes_enviados: informes };
    } finally { await conn.end(); }
}

// Exclui o membro (direito de exclusão). Visitantes que ele convidou continuam, sem o vínculo;
// lançamentos ficam sem contribuinte (FK SET NULL) e os registros de envio do informe somem (CASCADE).
async function deleteMembro(id_membro, id_igreja) {
    const conn = await banco.connect();
    try {
        await conn.beginTransaction();
        const [[membro]] = await conn.query('SELECT id_membro FROM membro WHERE id_membro = ? AND id_igreja = ? FOR UPDATE', [id_membro, id_igreja]);
        if (!membro) throw new Error('Membro não encontrado.');
        await conn.query('UPDATE visitante SET id_membro = NULL WHERE id_membro = ?', [id_membro]);
        const [result] = await conn.query('DELETE FROM membro WHERE id_membro = ? AND id_igreja = ?', [id_membro, id_igreja]);
        if (result.affectedRows !== 1) throw new Error('Membro não encontrado.');
        await conn.commit();
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        await conn.end();
    }
}

export default {
    selectAniversariantes, selectCarteirinha, exportarDados, createMembro, countMembros, updateMembro, selectMembro, selectMembroOnly, getIgrejas, selectDepartamentos, selectMembrosPorMatriz, deleteMembro};
