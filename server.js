require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
const nodemailer = require('nodemailer');

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const pool = new Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 5432,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    options: '-c search_path=portaria',
});

const mailTransporter = process.env.SMTP_HOST
    ? nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT) || 587,
        secure: Number(process.env.SMTP_PORT) === 465,
        auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS,
        },
    })
    : null;

function resolverDataManual(valor) {
    if (!valor) return new Date();
    const dt = new Date(valor);
    return Number.isNaN(dt.getTime()) ? new Date() : dt;
}

async function verificarAdmin(req, res, next) {
    try {
        const usuarioReq = String(
            req.body?.solicitante_usuario || req.query?.solicitante_usuario || req.headers['x-usuario'] || ''
        )
            .trim()
            .toLowerCase();

        if (!usuarioReq) {
            return res.status(403).json({ error: 'Apenas o administrador pode realizar esta operação.' });
        }

        const { rows } = await pool.query(
            `SELECT perfil, usuario
             FROM vigilantes
             WHERE LOWER(usuario) = $1 AND ativo = TRUE
             LIMIT 1`,
            [usuarioReq]
        );

        const vig = rows[0];
        if (!vig || (String(vig.perfil).toUpperCase() !== 'ADMIN' && String(vig.usuario).toLowerCase() !== 'admin')) {
            return res.status(403).json({ error: 'Permissão negada: perfil ADMIN obrigatório.' });
        }

        return next();
    } catch (err) {
        console.error('Erro ao verificar permissão de admin:', err);
        return res.status(500).json({ error: 'Erro interno ao validar permissão.' });
    }
}

async function enviarEmailEncomenda(encomenda) {
    if (!mailTransporter) return;

    try {
        const colabRes = await pool.query(
            `SELECT nome, email
             FROM colaboradores
             WHERE LOWER(TRIM(nome)) = LOWER(TRIM($1))
               AND email IS NOT NULL
               AND TRIM(email) <> ''
             LIMIT 1`,
            [encomenda.destinatario]
        );

        const colaborador = colabRes.rows[0];
        if (!colaborador) return;

        const dataFormatada = new Date(encomenda.data_chegada).toLocaleString('pt-BR', {
            timeZone: 'America/Belem',
        });

        const assunto = `📦 Encomenda recebida na Portaria (${encomenda.remetente || 'Novo volume'})`;

        const textoSimples =
            `Olá, ${colaborador.nome}!\n\n` +
            `Uma encomenda foi registrada para você na portaria.\n\n` +
            `• Remetente: ${encomenda.remetente || 'Não informado'}\n` +
            `• Volume / NF: ${encomenda.tipo_volume || 'Não informado'}\n` +
            `• Setor: ${encomenda.setor || '-'}\n` +
            `• Data / Hora: ${dataFormatada}\n\n` +
            `Por favor, compareça à portaria para realizar a retirada.`;

        const corpoHtml = `
            <div style="font-family: Arial, sans-serif; color: #0f172a; background-color: #ffffff; padding: 16px; max-width: 540px; border: 1px solid #e2e8f0; border-radius: 8px;">
                <h2 style="color: #0f172a; margin: 0 0 8px; font-size: 18px;">📦 Nova Encomenda na Portaria</h2>
                <p style="color: #0f172a; margin: 0 0 10px;">Olá, <strong>${colaborador.nome}</strong>!</p>
                <p style="color: #0f172a; margin: 0 0 14px;">Uma encomenda foi registrada para você na portaria:</p>
                <table style="width: 100%; border-collapse: collapse; margin: 12px 0 16px; font-size: 14px; background-color: #ffffff; color: #0f172a;">
                    <tr>
                        <td style="padding: 8px; border: 1px solid #cbd5e1; background-color: #f1f5f9; color: #0f172a; width: 35%;"><strong>Remetente</strong></td>
                        <td style="padding: 8px; border: 1px solid #cbd5e1; background-color: #ffffff; color: #0f172a;">${encomenda.remetente || 'Não informado'}</td>
                    </tr>
                    <tr>
                        <td style="padding: 8px; border: 1px solid #cbd5e1; background-color: #f1f5f9; color: #0f172a;"><strong>Volume / NF</strong></td>
                        <td style="padding: 8px; border: 1px solid #cbd5e1; background-color: #ffffff; color: #0f172a;">${encomenda.tipo_volume || 'Não informado'}</td>
                    </tr>
                    <tr>
                        <td style="padding: 8px; border: 1px solid #cbd5e1; background-color: #f1f5f9; color: #0f172a;"><strong>Setor</strong></td>
                        <td style="padding: 8px; border: 1px solid #cbd5e1; background-color: #ffffff; color: #0f172a;">${encomenda.setor || '-'}</td>
                    </tr>
                    <tr>
                        <td style="padding: 8px; border: 1px solid #cbd5e1; background-color: #f1f5f9; color: #0f172a;"><strong>Data / Hora</strong></td>
                        <td style="padding: 8px; border: 1px solid #cbd5e1; background-color: #ffffff; color: #0f172a;">${dataFormatada}</td>
                    </tr>
                </table>
                <p style="font-size: 13px; color: #334155; margin: 0;">Por favor, compareça à portaria para realizar a retirada.</p>
            </div>
        `;

        await mailTransporter.sendMail({
            from: `"Sistema Portaria — Polo Segurança" <${process.env.SMTP_USER}>`,
            to: colaborador.email,
            subject: assunto,
            text: textoSimples,
            html: corpoHtml,
        });

        console.log(`E-mail de encomenda enviado para ${colaborador.email}`);
    } catch (err) {
        console.error('Falha ao enviar e-mail da encomenda:', err.message);
    }
}

// ================= LOGIN DO VIGILANTE =================
app.post('/api/login', async (req, res) => {
    const { usuario, senha } = req.body;
    if (!usuario || !String(usuario).trim() || !senha) {
        return res.status(400).json({ error: 'Informe usuário e senha.' });
    }
    try {
        const senhaHash = crypto.createHash('sha256').update(String(senha)).digest('hex');
        const result = await pool.query(
            `SELECT id, nome, usuario, perfil
             FROM vigilantes
             WHERE LOWER(usuario) = LOWER($1) AND senha_hash = $2 AND ativo = TRUE
             LIMIT 1`,
            [String(usuario).trim(), senhaHash]
        );
        if (!result.rows.length) {
            return res.status(401).json({ error: 'Usuário ou senha inválidos.' });
        }
        res.json({ vigilante: result.rows[0] });
    } catch (err) {
        console.error('Erro em POST /api/login:', err);
        res.status(500).json({ error: 'Erro interno ao autenticar.' });
    }
});

// ================= BUSCA E CADASTRO DE COLABORADORES =================
app.get('/api/colaboradores', async (req, res) => {
    const termo = (req.query.q || '').trim();
    try {
        if (!termo) {
            const todos = await pool.query(
                'SELECT id, nome, departamento, matricula, email FROM colaboradores ORDER BY nome ASC'
            );
            return res.json(todos.rows);
        }
        const result = await pool.query(
            `SELECT id, nome, departamento, matricula, email
             FROM colaboradores
             WHERE nome ILIKE $1
                OR COALESCE(matricula, '') ILIKE $1
                OR COALESCE(departamento, '') ILIKE $1
                OR COALESCE(email, '') ILIKE $1
             ORDER BY nome ASC
             LIMIT 50`,
            [`%${termo}%`]
        );
        res.json(result.rows);
    } catch (err) {
        console.error('Erro em GET /api/colaboradores:', err);
        res.status(500).json({ error: 'Erro interno ao buscar colaboradores.' });
    }
});

app.post('/api/colaboradores', verificarAdmin, async (req, res) => {
    const { nome, departamento, matricula, email } = req.body;
    if (!nome || !String(nome).trim()) {
        return res.status(400).json({ error: 'Nome do colaborador é obrigatório.' });
    }
    try {
        const result = await pool.query(
            `INSERT INTO colaboradores (nome, departamento, matricula, email)
             VALUES ($1, $2, $3, $4) RETURNING *`,
            [
                String(nome).trim(),
                departamento ? String(departamento).trim() : null,
                matricula ? String(matricula).trim() : null,
                email ? String(email).trim().toLowerCase() : null
            ]
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        console.error('Erro em POST /api/colaboradores:', err);
        res.status(500).json({ error: 'Erro interno ao cadastrar colaborador.' });
    }
});

app.delete('/api/colaboradores/:id', verificarAdmin, async (req, res) => {
    try {
        await pool.query('DELETE FROM colaboradores WHERE id = $1', [req.params.id]);
        res.json({ ok: true });
    } catch (err) {
        console.error('Erro em DELETE /api/colaboradores/:id:', err);
        res.status(500).json({ error: 'Erro interno ao excluir colaborador.' });
    }
});

// ================= BUSCA E CADASTRO DE CARROS DA FROTA =================
app.get('/api/frotas', async (req, res) => {
    const termo = (req.query.q || '').trim();
    try {
        if (!termo) {
            const todos = await pool.query(
                'SELECT id, placa, modelo, km_atual FROM frotas_veiculos WHERE ativo = TRUE ORDER BY placa ASC LIMIT 50'
            );
            return res.json(todos.rows);
        }
        const result = await pool.query(
            `SELECT id, placa, modelo, km_atual
             FROM frotas_veiculos
             WHERE ativo = TRUE AND (placa ILIKE $1 OR modelo ILIKE $1)
             ORDER BY placa ASC
             LIMIT 50`,
            [`%${termo}%`]
        );
        res.json(result.rows);
    } catch (err) {
        console.error('Erro em GET /api/frotas:', err);
        res.status(500).json({ error: 'Erro interno ao buscar veículos da frota.' });
    }
});

app.post('/api/frotas', verificarAdmin, async (req, res) => {
    const { placa, modelo, km_atual } = req.body;
    if (!placa || !String(placa).trim() || !modelo || !String(modelo).trim()) {
        return res.status(400).json({ error: 'Placa e Modelo são obrigatórios.' });
    }
    try {
        const result = await pool.query(
            `INSERT INTO frotas_veiculos (placa, modelo, km_atual)
             VALUES ($1, $2, $3) RETURNING *`,
            [
                String(placa).trim().toUpperCase(),
                String(modelo).trim(),
                km_atual !== '' && km_atual !== null && km_atual !== undefined ? Number(km_atual) : null
            ]
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        if (err.code === '23505') {
            return res.status(400).json({ error: 'Já existe um veículo cadastrado com essa placa.' });
        }
        console.error('Erro em POST /api/frotas:', err);
        res.status(500).json({ error: 'Erro interno ao cadastrar veículo.' });
    }
});

app.delete('/api/frotas/:id', verificarAdmin, async (req, res) => {
    try {
        await pool.query('DELETE FROM frotas_veiculos WHERE id = $1', [req.params.id]);
        res.json({ ok: true });
    } catch (err) {
        console.error('Erro em DELETE /api/frotas/:id:', err);
        res.status(500).json({ error: 'Erro interno ao excluir veículo.' });
    }
});

// ================= ROTAS DE PEDESTRES =================
app.get('/api/pedestres', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM portaria_pedestres ORDER BY id DESC LIMIT 100');
        res.json(result.rows);
    } catch (err) {
        console.error('Erro em GET /api/pedestres:', err);
        res.status(500).json({ error: 'Erro interno ao listar pedestres.' });
    }
});

app.post('/api/pedestres', async (req, res) => {
    const {
        nome,
        documento,
        empresa,
        tipo,
        responsavel,
        departamento,
        destino,
        cracha,
        foto_cracha,
        observacao,
        registrado_por,
        data_entrada
    } = req.body;

    const ehVisitante = tipo === 'Visitante';
    const ehColab = tipo === 'Colaborador';

    if (!tipo || !String(tipo).trim()) {
        return res.status(400).json({ error: 'Tipo de pedestre é obrigatório.' });
    }

    if (!nome || !String(nome).trim()) {
        return res.status(400).json({ error: 'Nome é obrigatório.' });
    }

    if (ehVisitante) {
        if (!documento || !String(documento).trim()) {
            return res.status(400).json({ error: 'Documento (RG ou CPF) é obrigatório para Visitante.' });
        }
        if (!destino || !String(destino).trim()) {
            return res.status(400).json({ error: 'Destino é obrigatório para Visitante.' });
        }
    }

    try {
        const dataEntradaResolvida = resolverDataManual(data_entrada);
        const result = await pool.query(
            `INSERT INTO portaria_pedestres
                (nome, documento, empresa, tipo, responsavel, departamento, destino, cracha, foto_cracha, observacao, registrado_por, data_entrada)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
             RETURNING *`,
            [
                String(nome).trim(),
                ehColab ? null : (documento ? String(documento).trim() : null),
                ehColab ? null : (empresa ? String(empresa).trim() : null),
                String(tipo).trim(),
                ehColab ? null : (responsavel ? String(responsavel).trim() : null),
                ehColab ? (departamento ? String(departamento).trim() : null) : null,
                ehColab ? null : (destino ? String(destino).trim() : null),
                ehColab ? null : (cracha ? String(cracha).trim() : null),
                ehColab ? null : (foto_cracha || null),
                ehColab ? null : (observacao ? String(observacao).trim() : null),
                registrado_por ? String(registrado_por).trim() : 'Não informado',
                dataEntradaResolvida
            ]
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        console.error('Erro em POST /api/pedestres:', err);
        res.status(500).json({ error: 'Erro interno ao registrar pedestre.' });
    }
});

app.put('/api/pedestres/:id/saida', async (req, res) => {
    const { finalizado_por } = req.body || {};
    try {
        const result = await pool.query(
            `UPDATE portaria_pedestres
             SET data_saida = CURRENT_TIMESTAMP, status = 'FINALIZADO', finalizado_por = COALESCE($2, finalizado_por)
             WHERE id = $1 RETURNING *`,
            [req.params.id, finalizado_por || null]
        );
        res.json(result.rows[0]);
    } catch (err) {
        console.error('Erro em PUT /api/pedestres/:id/saida:', err);
        res.status(500).json({ error: 'Erro interno ao registrar saída de pedestre.' });
    }
});

// ================= ROTAS DE VEÍCULOS / FROTAS =================
app.get('/api/veiculos', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM portaria_veiculos ORDER BY id DESC LIMIT 100');
        res.json(result.rows);
    } catch (err) {
        console.error('Erro em GET /api/veiculos:', err);
        res.status(500).json({ error: 'Erro interno ao listar veículos.' });
    }
});

app.post('/api/veiculos', async (req, res) => {
    const {
        tipo_operacao,
        veiculo_frota_id,
        placa,
        modelo,
        motorista,
        destino_origem,
        km_inicial,
        observacao,
        registrado_por,
        data_entrada_saida
    } = req.body;

    if (!placa || !String(placa).trim() || !modelo || !String(modelo).trim() || !motorista || !String(motorista).trim()) {
        return res.status(400).json({ error: 'Placa, modelo e motorista são obrigatórios.' });
    }

    const statusInicial = tipo_operacao === 'FROTA_SAIDA' ? 'EM_TRANSITO' : 'NO_PATIO';
    try {
        const dataMovResolvida = resolverDataManual(data_entrada_saida);
        const result = await pool.query(
            `INSERT INTO portaria_veiculos
                (tipo_operacao, veiculo_frota_id, placa, modelo, motorista, destino_origem, km_inicial, observacao, status, registrado_por, data_entrada_saida)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
            [
                tipo_operacao || 'FROTA_SAIDA',
                veiculo_frota_id || null,
                String(placa).trim().toUpperCase(),
                String(modelo).trim(),
                String(motorista).trim(),
                destino_origem ? String(destino_origem).trim() : null,
                km_inicial !== '' && km_inicial !== null && km_inicial !== undefined ? Number(km_inicial) : null,
                observacao ? String(observacao).trim() : null,
                statusInicial,
                registrado_por ? String(registrado_por).trim() : 'Não informado',
                dataMovResolvida
            ]
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        console.error('Erro em POST /api/veiculos:', err);
        res.status(500).json({ error: 'Erro interno ao registrar movimentação de veículo.' });
    }
});

app.put('/api/veiculos/:id/finalizar', async (req, res) => {
    const { km_final, finalizado_por } = req.body || {};
    const kmFinalNum = km_final !== '' && km_final !== null && km_final !== undefined ? Number(km_final) : null;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(
            `UPDATE portaria_veiculos
             SET data_retorno_saida = CURRENT_TIMESTAMP, km_final = $1, status = 'FINALIZADO', finalizado_por = COALESCE($3, finalizado_por)
             WHERE id = $2 RETURNING *`,
            [kmFinalNum, req.params.id, finalizado_por || null]
        );
        const veiculo = result.rows[0];
        if (veiculo && veiculo.veiculo_frota_id && kmFinalNum !== null) {
            await client.query(
                'UPDATE frotas_veiculos SET km_atual = $1 WHERE id = $2',
                [kmFinalNum, veiculo.veiculo_frota_id]
            );
        }
        await client.query('COMMIT');
        res.json(veiculo);
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('Erro em PUT /api/veiculos/:id/finalizar:', err);
        res.status(500).json({ error: 'Erro interno ao finalizar movimentação de veículo.' });
    } finally {
        client.release();
    }
});

// ================= ROTAS DE ENCOMENDAS =================
app.get('/api/encomendas', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM portaria_encomendas ORDER BY id DESC LIMIT 100');
        res.json(result.rows);
    } catch (err) {
        console.error('Erro em GET /api/encomendas:', err);
        res.status(500).json({ error: 'Erro interno ao listar encomendas.' });
    }
});

app.post('/api/encomendas', async (req, res) => {
    const {
        destinatario,
        setor,
        remetente,
        tipo_volume,
        codigo_rastreio,
        porteiro_recebeu,
        registrado_por,
        data_chegada
    } = req.body;

    if (!destinatario || !String(destinatario).trim()) {
        return res.status(400).json({ error: 'Destinatário é obrigatório.' });
    }

    try {
        const dataChegadaResolvida = resolverDataManual(data_chegada);
        const result = await pool.query(
            `INSERT INTO portaria_encomendas
                (destinatario, setor, remetente, tipo_volume, codigo_rastreio, porteiro_recebeu, registrado_por, data_chegada)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
            [
                String(destinatario).trim(),
                setor ? String(setor).trim() : null,
                remetente ? String(remetente).trim() : null,
                tipo_volume ? String(tipo_volume).trim() : null,
                codigo_rastreio ? String(codigo_rastreio).trim() : null,
                porteiro_recebeu ? String(porteiro_recebeu).trim() : null,
                registrado_por ? String(registrado_por).trim() : 'Não informado',
                dataChegadaResolvida
            ]
        );

        const encomendaSalva = result.rows[0];
        enviarEmailEncomenda(encomendaSalva);

        res.status(201).json(encomendaSalva);
    } catch (err) {
        console.error('Erro em POST /api/encomendas:', err);
        res.status(500).json({ error: 'Erro interno ao registrar encomenda.' });
    }
});

app.put('/api/encomendas/:id/entregar', async (req, res) => {
    const { retirado_por, entregue_por } = req.body || {};
    try {
        const result = await pool.query(
            `UPDATE portaria_encomendas
             SET data_entrega = CURRENT_TIMESTAMP, retirado_por = $1, status = 'ENTREGUE', entregue_por = COALESCE($3, entregue_por)
             WHERE id = $2 RETURNING *`,
            [retirado_por, req.params.id, entregue_por || null]
        );
        res.json(result.rows[0]);
    } catch (err) {
        console.error('Erro em PUT /api/encomendas/:id/entregar:', err);
        res.status(500).json({ error: 'Erro interno ao registrar entrega de encomenda.' });
    }
});

// ================= RELATÓRIO GERAL =================
app.get('/api/relatorios', async (req, res) => {
    const { dataInicio, dataFim, modulo = 'todos' } = req.query;
    try {
        const params = [];
        const condicoes = [];

        if (modulo && modulo !== 'todos') {
            params.push(String(modulo));
            condicoes.push(`modulo_chave = $${params.length}`);
        }
        if (dataInicio) {
            params.push(`${dataInicio} 00:00:00`);
            condicoes.push(`data_inicio >= $${params.length}`);
        }
        if (dataFim) {
            params.push(`${dataFim} 23:59:59`);
            condicoes.push(`data_inicio <= $${params.length}`);
        }

        const whereClause = condicoes.length ? `WHERE ${condicoes.join(' AND ')}` : '';
        const result = await pool.query(
            `SELECT *
             FROM vw_relatorio_portaria
             ${whereClause}
             ORDER BY data_inicio DESC NULLS LAST
             LIMIT 500`,
            params
        );
        res.json(result.rows);
    } catch (err) {
        console.error('Erro em GET /api/relatorios:', err);
        res.status(500).json({ error: 'Erro interno ao gerar relatório.' });
    }
});

// ================= CRUD DE VIGILANTES =================
app.get('/api/vigilantes', verificarAdmin, async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT id, nome, usuario, perfil, ativo FROM vigilantes ORDER BY nome ASC'
        );
        res.json(result.rows);
    } catch (err) {
        console.error('Erro em GET /api/vigilantes:', err);
        res.status(500).json({ error: 'Erro interno ao listar vigilantes.' });
    }
});

app.post('/api/vigilantes', verificarAdmin, async (req, res) => {
    const { nome, usuario, senha, perfil } = req.body;
    if (!nome || !String(nome).trim() || !usuario || !String(usuario).trim() || !senha || !String(senha).trim()) {
        return res.status(400).json({ error: 'Nome, usuário e senha são obrigatórios.' });
    }
    try {
        const senhaHash = crypto.createHash('sha256').update(String(senha)).digest('hex');
        const result = await pool.query(
            `INSERT INTO vigilantes (nome, usuario, senha_hash, perfil)
             VALUES ($1, $2, $3, $4)
             RETURNING id, nome, usuario, perfil, ativo`,
            [
                String(nome).trim(),
                String(usuario).trim().toLowerCase(),
                senhaHash,
                perfil || 'VIGILANTE'
            ]
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        if (err.code === '23505') {
            return res.status(400).json({ error: 'Já existe um vigilante com este nome de usuário.' });
        }
        console.error('Erro em POST /api/vigilantes:', err);
        res.status(500).json({ error: 'Erro interno ao cadastrar vigilante.' });
    }
});

app.delete('/api/vigilantes/:id', verificarAdmin, async (req, res) => {
    try {
        await pool.query('DELETE FROM vigilantes WHERE id = $1', [req.params.id]);
        res.json({ ok: true });
    } catch (err) {
        console.error('Erro em DELETE /api/vigilantes/:id:', err);
        res.status(500).json({ error: 'Erro interno ao excluir vigilante.' });
    }
});

// Listar chaves cadastradas (com filtro opcional ?q=)
app.get('/api/chaves', async (req, res) => {
    try {
        const q = String(req.query.q || '').trim();
        if (!q) {
            const { rows } = await pool.query(
                'SELECT * FROM chaves_departamento ORDER BY departamento ASC, codigo ASC, nome_chave ASC'
            );
            return res.json(rows);
        }
        const { rows } = await pool.query(
            `SELECT * FROM chaves_departamento
             WHERE codigo ILIKE $1 OR nome_chave ILIKE $1 OR departamento ILIKE $1 OR COALESCE(descricao, '') ILIKE $1
             ORDER BY departamento ASC, codigo ASC, nome_chave ASC`,
            [`%${q}%`]
        );
        return res.json(rows);
    } catch (err) {
        console.error('Erro ao listar chaves:', err);
        return res.status(500).json({ error: 'Erro ao listar chaves.' });
    }
});

// Cadastrar nova chave de departamento (APENAS ADMIN)
app.post('/api/chaves', verificarAdmin, async (req, res) => {
    try {
        const codigo = String(req.body.codigo || '').trim().toUpperCase();
        const nome_chave = String(req.body.nome_chave || '').trim();
        const departamento = String(req.body.departamento || '').trim();
        const descricao = req.body.descricao ? String(req.body.descricao).trim() : null;

        if (!codigo || !nome_chave || !departamento) {
            return res.status(400).json({ error: 'Código, nome da chave e departamento são obrigatórios.' });
        }

        const { rows } = await pool.query(
            `INSERT INTO chaves_departamento (codigo, nome_chave, departamento, descricao, status)
             VALUES ($1, $2, $3, $4, 'DISPONIVEL')
             RETURNING *`,
            [codigo, nome_chave, departamento, descricao]
        );
        return res.status(201).json(rows[0]);
    } catch (err) {
        if (err.code === '23505') {
            return res.status(400).json({ error: 'Já existe uma chave cadastrada com este código.' });
        }
        console.error('Erro ao cadastrar chave:', err);
        return res.status(500).json({ error: 'Erro ao cadastrar chave.' });
    }
});

// Excluir chave cadastrada (APENAS ADMIN)
app.delete('/api/chaves/:id', verificarAdmin, async (req, res) => {
    try {
        const id = Number(req.params.id);
        const { rows: emUso } = await pool.query(
            `SELECT id FROM movimentacoes_chaves WHERE chave_id = $1 AND status = 'EM_USO' LIMIT 1`,
            [id]
        );
        if (emUso.length) {
            return res.status(400).json({ error: 'Não é possível excluir uma chave que está em uso.' });
        }

        await pool.query('DELETE FROM chaves_departamento WHERE id = $1', [id]);
        return res.json({ ok: true });
    } catch (err) {
        console.error('Erro ao excluir chave:', err);
        return res.status(500).json({ error: 'Erro ao excluir chave.' });
    }
});

// Listar movimentações de chaves
app.get('/api/movimentacoes-chaves', async (req, res) => {
    try {
        const { rows } = await pool.query(
            'SELECT * FROM movimentacoes_chaves ORDER BY data_retirada DESC, id DESC'
        );
        return res.json(rows);
    } catch (err) {
        console.error('Erro ao listar movimentações de chaves:', err);
        return res.status(500).json({ error: 'Erro ao listar movimentações de chaves.' });
    }
});

// Registrar retirada de chave (Vigilante)
app.post('/api/movimentacoes-chaves/retirar', async (req, res) => {
    const client = await pool.connect();
    try {
        const chave_id = Number(req.body.chave_id);
        const retirado_por = String(req.body.retirado_por || '').trim();
        const observacao_retirada = req.body.observacao_retirada
            ? String(req.body.observacao_retirada).trim()
            : null;
        const registrado_por = req.body.registrado_por
            ? String(req.body.registrado_por).trim()
            : 'Não informado';
        const data_retirada = req.body.data_retirada ? new Date(req.body.data_retirada) : new Date();

        if (!chave_id || !retirado_por) {
            return res.status(400).json({ error: 'Selecione a chave e informe quem irá retirar.' });
        }

        await client.query('BEGIN');

        const { rows: chaves } = await client.query(
            'SELECT * FROM chaves_departamento WHERE id = $1 FOR UPDATE',
            [chave_id]
        );
        const chave = chaves[0];
        if (!chave) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Chave não encontrada.' });
        }
        if (chave.status === 'EM_USO') {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Esta chave já está em uso no momento.' });
        }

        const { rows: movRows } = await client.query(
            `INSERT INTO movimentacoes_chaves (
                 chave_id, codigo_chave, nome_chave, departamento,
                 retirado_por, observacao_retirada, data_retirada, registrado_por, status
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'EM_USO')
             RETURNING *`,
            [
                chave.id,
                chave.codigo,
                chave.nome_chave,
                chave.departamento,
                retirado_por,
                observacao_retirada,
                Number.isNaN(data_retirada.getTime()) ? new Date() : data_retirada,
                registrado_por
            ]
        );

        await client.query(
            `UPDATE chaves_departamento SET status = 'EM_USO' WHERE id = $1`,
            [chave.id]
        );

        await client.query('COMMIT');
        return res.status(201).json(movRows[0]);
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('Erro ao registrar retirada de chave:', err);
        return res.status(500).json({ error: 'Erro ao registrar retirada de chave.' });
    } finally {
        client.release();
    }
});

// Registrar devolução de chave (Vigilante)
app.put('/api/movimentacoes-chaves/:id/devolver', async (req, res) => {
    const client = await pool.connect();
    try {
        const id = Number(req.params.id);
        const devolvido_por = String(req.body.devolvido_por || '').trim();
        const observacao_devolucao = req.body.observacao_devolucao
            ? String(req.body.observacao_devolucao).trim()
            : null;
        const finalizado_por = req.body.finalizado_por
            ? String(req.body.finalizado_por).trim()
            : 'Não informado';
        const data_devolucao = req.body.data_devolucao ? new Date(req.body.data_devolucao) : new Date();

        if (!devolvido_por) {
            return res.status(400).json({ error: 'Informe quem está devolvendo a chave.' });
        }

        await client.query('BEGIN');

        const { rows: movs } = await client.query(
            'SELECT * FROM movimentacoes_chaves WHERE id = $1 FOR UPDATE',
            [id]
        );
        const mov = movs[0];
        if (!mov) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Movimentação de chave não encontrada.' });
        }
        if (mov.status === 'DEVOLVIDA') {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Esta chave já foi devolvida.' });
        }

        const { rows: atualizadas } = await client.query(
            `UPDATE movimentacoes_chaves
             SET devolvido_por = $1,
                 observacao_devolucao = $2,
                 data_devolucao = $3,
                 finalizado_por = $4,
                 status = 'DEVOLVIDA'
             WHERE id = $5
             RETURNING *`,
            [
                devolvido_por,
                observacao_devolucao,
                Number.isNaN(data_devolucao.getTime()) ? new Date() : data_devolucao,
                finalizado_por,
                id
            ]
        );

        await client.query(
            `UPDATE chaves_departamento SET status = 'DISPONIVEL' WHERE id = $1`,
            [mov.chave_id]
        );

        await client.query('COMMIT');
        return res.json(atualizadas[0]);
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('Erro ao registrar devolução de chave:', err);
        return res.status(500).json({ error: 'Erro ao registrar devolução de chave.' });
    } finally {
        client.release();
    }
});

const PORT = Number(process.env.PORT) || 3030;
app.listen(PORT, '0.0.0.0', () => {
    console.log(`Servidor da Portaria rodando em http://0.0.0.0:${PORT} (Rede: http://10.64.10.100:${PORT})`);
});