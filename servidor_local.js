/**
 * =====================================================================
 * VIDE — Sistemas de Crescimento Comercial
 * Servidor Web Local e API REST Operacional da Equipe Digital
 * =====================================================================
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

// Suporte tanto para a pasta consolidada (03_AGENTES_DE_IA_E_TRIAGEM) quanto legado (equipe_digital_vide)
const moduloAgentesDir = fs.existsSync(path.join(__dirname, '03_AGENTES_DE_IA_E_TRIAGEM', 'config_ambiente.js')) 
    ? './03_AGENTES_DE_IA_E_TRIAGEM' 
    : './equipe_digital_vide';

const CONFIG = require(`${moduloAgentesDir}/config_ambiente`);
const PORTA = CONFIG.PORTA;
const HOST = CONFIG.HOST;
const DIRETORIO_RAIZ = __dirname;

const { executarFluxoTriagemParaCoordenador } = require(`${moduloAgentesDir}/conexao_triagem_coordenador`);
const { obterProjetoPorId, listarProjetos, salvarProjeto, registrarEvento } = require(`${moduloAgentesDir}/agente_02_coordenador/repositorio_projetos_tarefas`);
const { executarCicloCompletoDesenvolvedor } = require(`${moduloAgentesDir}/agente_03_desenvolvedor/executor_desenvolvedor`);
const { executarCicloCompletoBranding } = require(`${moduloAgentesDir}/agente_04_branding_design/executor_branding_design`);
const { executarCicloCompletoAtendimento } = require(`${moduloAgentesDir}/agente_05_atendimento/executor_atendimento`);
const { executarCicloCompletoAutomacao } = require(`${moduloAgentesDir}/agente_06_automacao/executor_automacao`);
const { executarCicloCompletoInteligencia } = require(`${moduloAgentesDir}/agente_07_inteligencia_comercial/executor_inteligencia_comercial`);
const {
    receberRegistroTriagem,
    autorizarProjetoComercialmente,
    interpretarComandoDiretora,
    interpretarComandoDiretoraComIA,
    conferirEntrega
} = require(`${moduloAgentesDir}/agente_02_coordenador/executor_coordenador`);
const { processarTriagemComIA, processarTriagemRevisada } = require(`${moduloAgentesDir}/agente_01_triagem/executor_triagem`);
const { executarDiagnosticoComercialVIDE } = require(`${moduloAgentesDir}/diagnostico_comercial_vide`);
const { seguranca } = require(`${moduloAgentesDir}/seguranca`);
const { db } = require(`${moduloAgentesDir}/banco_dados`);
const { whatsAppService } = require(`${moduloAgentesDir}/whatsapp_business_integration`);
const { storageService } = require(`${moduloAgentesDir}/storage_service`);
const { iaService } = require(`${moduloAgentesDir}/ia_service`);
const { servicoWebhooksSaida } = require(`${moduloAgentesDir}/servico_webhooks_saida`);
const { obterCatalogoCompleto } = require(`${moduloAgentesDir}/catalogo_solucoes_comerciais`);
const { servicoMotorInteligencia } = require(`${moduloAgentesDir}/servico_motor_inteligencia`);
const { servicoIngestaoComercial } = require(`${moduloAgentesDir}/servico_ingestao_comercial`);
const { sistemaBriefingEstrategico, ESTRUTURAS_BRIEFING, identificarEspecialidadeServico } = require(`${moduloAgentesDir}/sistema_briefing_estrategico`);

function garantirDocumentoEstrategicoProjeto(projeto) {
    if (!projeto) return null;
    const frentes = projeto.frentes_comerciais || [];
    const servicoPrincipal = projeto.servico_contratado || (frentes.length > 0 ? frentes[0] : (projeto.solicitacao_original || 'Sites & Landing Pages'));
    const clienteNome = projeto.empresa_contratante || projeto.cliente || 'Empresa Cliente';

    let modificado = false;
    if (!projeto.briefing_estrategico) {
        projeto.briefing_estrategico = sistemaBriefingEstrategico.iniciarBriefingDemanda({
            demandaOriginal: projeto.solicitacao_original || 'Demanda comercial cadastrada',
            servicoContratado: servicoPrincipal,
            cliente: clienteNome
        });
        modificado = true;
    }

    if (!projeto.documento_estrategico) {
        projeto.documento_estrategico = sistemaBriefingEstrategico.sintetizarDocumentoEstrategico({
            idProjeto: projeto.id_projeto || projeto.id,
            cliente: clienteNome,
            solicitacaoOriginal: projeto.solicitacao_original || 'Demanda comercial cadastrada',
            servicoContratado: servicoPrincipal,
            respostasBriefing: projeto.briefing_estrategico?.respostas_coletadas || {}
        });
        if (projeto.situacao_projeto === 'EM_EXECUCAO' || projeto.situacao_projeto === 'CONCLUIDO') {
            projeto.documento_estrategico.status_aprovacao = 'HOMOLOGADO_DIRETORIA';
            projeto.documento_estrategico.aprovado_por = projeto.responsavel_aprovacao || 'Douglas Paz — Diretor Executivo';
            projeto.documento_estrategico.data_aprovacao = projeto.autorizacao_comercial?.data_autorizacao || new Date().toISOString();
        }
        modificado = true;
    }

    if (modificado) {
        try { salvarProjeto(projeto); } catch (_) {}
    }
    return projeto;
}
const {
    FRENTES_COMERCIAIS,
    ESTADOS_SISTEMA,
    criarProjetoDemandaComercial,
    autorizarProjetoComercialmente: autorizarProjetoSistemaExecucao,
    verificarAutorizacaoEPredecessores,
    executarTarefaProjeto,
    avaliarEntregaTarefa,
    executarCorrecaoTarefa,
    obterDossieExecucaoProjeto
} = require(`${moduloAgentesDir}/servico_execucao_servicos`);

// Timestamp de cooldown para proteção de custos da API de IA
let ultimaAuditoriaIaTimestamp = 0;
const MAPA_IDEMPOTENCIA_WEBHOOK_TRIAGEM = new Map();

const CATALOGO_EQUIPE_DIGITAL = [
    {
        id: 'agente_02_coordenador',
        numero: '02',
        nome: 'Gabriel Rocha',
        genero: 'M',
        papel: 'Coordenador Geral & Estrategista',
        icone: 'fa-diagram-project',
        cor: '#3B82F6',
        iniciais: 'GR',
        descricao: 'Lidera o planejamento operacional, organiza o fluxo de etapas da equipe, monitora prazos e solicita suas aprovações executivas.',
        o_que_faz: 'Recebe seus objetivos em linguagem natural, estrutura o plano de etapas no fluxo de trabalho, orquestra a esteira e reúne todos os entregáveis para sua decisão.',
        entregaveis_tipicos: 'Planos de trabalho, distribuição de tarefas no fluxo e dossiês executivos de conclusão.',
        status: 'DISPONIVEL',
        status_label: 'Online • Liderança Operacional'
    },
    {
        id: 'agente_01_triagem',
        numero: '01',
        nome: 'Lucas Fontana',
        genero: 'M',
        papel: 'Triagem Comercial & Qualificação',
        icone: 'fa-filter',
        cor: '#0EA5E9',
        iniciais: 'LF',
        descricao: 'Acolhe demandas comerciais de clientes, identifica dores reais, analisa maturidade comercial e enquadra no pacote ideal da VIDE.',
        o_que_faz: 'Avalia o perfil da empresa interessada, separa sintomas de causas reais e prepara o resumo inicial de qualificação para o Coordenador.',
        entregaveis_tipicos: 'Fichas de diagnóstico preliminar, perguntas de qualificação e enquadramento de pacote comercial.',
        status: 'DISPONIVEL',
        status_label: 'Online • Pronto para Triagem'
    },
    {
        id: 'agente_04_branding_design',
        numero: '04',
        nome: 'Helena Prado',
        genero: 'F',
        papel: 'Diretora de Arte & Brand Designer',
        icone: 'fa-palette',
        cor: '#EC4899',
        iniciais: 'HP',
        descricao: 'Desenvolve identidades visuais sofisticadas, logotipos vetoriais em SVG, paletas de cores com contraste acessível e guias de estilo.',
        o_que_faz: 'Cria ativos de design refinados que transmitem autoridade imediata, elegância e profissionalismo aos clientes do negócio.',
        entregaveis_tipicos: 'Logotipos em SVG, Design Tokens em CSS/JSON e Guia de Marca interativo.',
        status: 'DISPONIVEL',
        status_label: 'Online • Pronta para Design'
    },
    {
        id: 'agente_03_desenvolvedor',
        numero: '03',
        nome: 'Rafael Duarte',
        genero: 'M',
        papel: 'Engenheiro & Desenvolvedor Web',
        icone: 'fa-code',
        cor: '#2563EB',
        iniciais: 'RD',
        descricao: 'Programa landing pages responsivas, mobile-first, limpas e ultrarrápidas em HTML5, CSS e JavaScript sem dependências pesadas.',
        o_que_faz: 'Constrói a vitrine digital da empresa, integrando botões de contato direto para WhatsApp e garantindo tempos de abertura inferiores a 1,2s.',
        entregaveis_tipicos: 'Páginas web completas (HTML/CSS/JS), código-fonte e manuais de publicação.',
        status: 'DISPONIVEL',
        status_label: 'Online • Pronto para Código'
    },
    {
        id: 'agente_05_atendimento',
        numero: '05',
        nome: 'Camila Silveira',
        genero: 'F',
        papel: 'Especialista em Atendimento & Vendas',
        icone: 'fa-comments',
        cor: '#10B981',
        iniciais: 'CS',
        descricao: 'Cria roteiros comerciais para WhatsApp, treina respostas para as maiores objeções e redige mensagens persuasivas humanizadas.',
        o_que_faz: 'Capacita a recepção ou equipe de vendas da empresa a atender clientes com velocidade, quebrar resistências de preço e fechar negócios.',
        entregaveis_tipicos: 'Roteiros de abordagem rápida, matriz de 5 maiores objeções e cadências de mensagem.',
        status: 'DISPONIVEL',
        status_label: 'Online • Pronta para Roteiros'
    },
    {
        id: 'agente_06_automacao',
        numero: '06',
        nome: 'Thiago Meireles',
        genero: 'M',
        papel: 'Engenheiro de Automações & Processos',
        icone: 'fa-gears',
        cor: '#F59E0B',
        iniciais: 'TM',
        descricao: 'Mapeia fluxos de trabalho, desenha integrações via webhooks/n8n e automatiza processos repetitivos para não perder nenhum lead.',
        o_que_faz: 'Conecta formulários de sites a CRMs, cria notificações instantâneas e evita retrabalho operacional.',
        entregaveis_tipicos: 'Fluxos visuais em JSON para n8n, regras de deduplicação e gatilhos de integração.',
        status: 'DISPONIVEL',
        status_label: 'Online • Pronto para Automação'
    },
    {
        id: 'agente_07_inteligencia_comercial',
        numero: '07',
        nome: 'Matheus Barreto',
        genero: 'M',
        papel: 'Inteligência Comercial & Growth 7D',
        icone: 'fa-chart-line',
        cor: '#8B5CF6',
        iniciais: 'MB',
        descricao: 'Analisa taxas de conversão, custos de aquisição e indicadores de funil, indicando onde a empresa está perdendo dinheiro e o que priorizar.',
        o_que_faz: 'Mapeia gargalos matemáticos, audita interações e propõe Recomendações de Menor Intervenção Viável (MIV) pelo Motor 7D.',
        entregaveis_tipicos: 'Diagnóstico Comercial 7D, dossiês de causa-raiz e planos de melhorias recomendadas.',
        status: 'DISPONIVEL',
        status_label: 'Online • Pronto para Inteligência'
    }
];

const TIPOS_MIME = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.pdf': 'application/pdf',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.md': 'text/markdown; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8'
};

/**
 * Lê o corpo da requisição POST como texto bruto
 */
function lerCorpoTexto(req) {
    return new Promise((resolve, reject) => {
        let corpo = '';
        req.on('data', chunk => { corpo += chunk; });
        req.on('end', () => resolve(corpo));
        req.on('error', err => reject(err));
    });
}

/**
 * Lê o corpo da requisição POST como JSON
 */

function sanitizarPayloadResposta(obj) {
    if (!obj) return obj;
    try {
        let str = typeof obj === 'string' ? obj : JSON.stringify(obj);
        str = str.replace(/\uFFFD/g, '')
                 .replace(/AutoPeas/g, 'AutoPeças')
                 .replace(/reestruturao/g, 'reestruturação')
                 .replace(/Presena/g, 'Presença')
                 .replace(/automao/g, 'automação')
                 .replace(/Liderana/g, 'Liderança')
                 .replace(/Agente 01/g, 'Lucas Fontana (Triagem)')
                 .replace(/Agente 02/g, 'Gabriel Rocha (Coordenador)')
                 .replace(/Agente 03/g, 'Rafael Duarte (Dev)')
                 .replace(/Agente 04/g, 'Helena Prado (Design)')
                 .replace(/Agente 05/g, 'Camila Silveira (Atendimento)')
                 .replace(/Agente 06/g, 'Thiago Meireles (Automação)')
                 .replace(/Agente 07/g, 'Matheus Barreto (Inteligência)')
                             .replace(/AGT-0?1/g, 'Lucas Fontana (Triagem)')
                             .replace(/AGT-0?2/g, 'Gabriel Rocha (Coordenador)')
                             .replace(/AGT-0?3/g, 'Rafael Duarte (Dev)')
                             .replace(/AGT-0?4/g, 'Helena Prado (Design)')
                             .replace(/AGT-0?5/g, 'Camila Silveira (Atendimento)')
                             .replace(/AGT-0?6/g, 'Thiago Meireles (Automação)')
                             .replace(/AGT-0?7/g, 'Matheus Barreto (Inteligência)');
        return typeof obj === 'string' ? str : JSON.parse(str);
    } catch (_) {
        return obj;
    }
}

function lerCorpoJson(req) {
    return lerCorpoTexto(req).then(texto => {
        if (!texto || texto.trim() === '') return {};
        return JSON.parse(texto);
    });
}

/**
 * Validação rigorosa de autenticação para rotas administrativas (JWT Bearer)
 */
function verificarAutenticacaoAdmin(req) {
    const authHeader = req.headers['authorization'] || '';
    if (!authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.substring(7).trim();
    const payload = seguranca.validarToken(token);
    if (!payload) return null;
    if (payload.papel === 'DIRETOR' || payload.papel === 'DIRETORA' || payload.papel === 'ADMIN') {
        return payload;
    }
    return null;
}

/**
 * Validação rigorosa de autenticação e permissões RBAC para rotas da API (JWT Bearer)
 * Retorna o payload do usuário autenticado se válido; caso contrário, envia resposta HTTP 401/403 e retorna null.
 */
function exigirAutenticacao(req, res, papeisPermitidos = null) {
    const auth = seguranca.autenticarRequisicao(req);
    if (!auth.autenticado) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ 
            sucesso: false, 
            erro: 'Acesso não autorizado. É necessário fornecer um token JWT Bearer válido.' 
        }));
        return null;
    }
    if (papeisPermitidos && papeisPermitidos.length > 0) {
        const papel = auth.usuario?.papel;
        if (!papeisPermitidos.includes(papel)) {
            res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ 
                sucesso: false, 
                erro: `Acesso negado. O perfil [${papel || 'DESCONHECIDO'}] não possui permissão para esta operação.` 
            }));
            return null;
        }
    }
    return auth.usuario;
}

/**
 * Executa sequencialmente o pipeline completo dos 7 especialistas da VIDE
 * salvando todos os entregáveis duráveis no PostgreSQL através do storageService
 */
function executarEsteiraCompletaEspecialistas(idProjeto) {
    const projeto = obterProjetoPorId(idProjeto);
    if (!projeto) throw new Error('Projeto ' + idProjeto + ' não encontrado.');

    const resultados = [];
    if (projeto.autorizacao_comercial?.status !== 'AUTORIZADO' && projeto.autorizacao_status !== 'AUTORIZADO') {
        throw new Error('[BLOQUEIO_AUTORIZACAO_COMERCIAL] Projeto [' + idProjeto + '] está em AGUARDANDO_AUTORIZACAO_COMERCIAL. Nenhum especialista pode iniciar execução sem autorização comercial formal da Diretoria Executiva.');
    }

    let prjAtual = obterProjetoPorId(idProjeto);

    // Multi-pass topological runner: executa as tarefas desbloqueadas até resolver o grafo DAG
    for (let passada = 1; passada <= 6; passada++) {
        let executouNestaPassada = false;
        prjAtual = obterProjetoPorId(idProjeto);
        const tarefas = prjAtual.grafo_tarefas || [];

        // Identifica tarefas prontas para execução (EM_EXECUCAO ou PRONTA_PARA_EXECUCAO) cujas dependências já foram concluídas
        const tarefasProntas = tarefas.filter(t => {
            const estadoValido = (t.estado === 'EM_EXECUCAO' || t.estado === 'PRONTA_PARA_EXECUCAO');
            if (!estadoValido) return false;
            if (!t.dependencias || t.dependencias.length === 0) return true;
            return t.dependencias.every(depId => {
                const dep = tarefas.find(d => (d.id_tarefa || d.id) === depId);
                return dep && (dep.estado === 'CONCLUIDO' || dep.estado === 'APROVADA');
            });
        });

        for (const tsk of tarefasProntas) {
            try {
                const idTsk = tsk.id_tarefa || tsk.id;
                const resExec = executarTarefaProjeto({
                    idProjeto,
                    idTarefa: idTsk,
                    usuarioExecucao: 'Coordenador Geral (Esteira Automática)'
                });
                let estadoFinalTarefa = resExec.estado || 'AGUARDANDO_APROVACAO';
                if (resExec.sucesso) {
                    const resAval = avaliarEntregaTarefa({
                        idProjeto,
                        idTarefa: idTsk,
                        aprovado: true,
                        parecer: 'Entrega auditada e homologada automaticamente na esteira integrada pelo Coordenador Geral Gabriel Rocha.',
                        responsavelAvaliacao: 'Gabriel Rocha — Coordenador Geral'
                    });
                    estadoFinalTarefa = resAval.novo_estado || 'CONCLUIDO';
                }
                resultados.push({
                    especialista: tsk.especialista,
                    tarefa: idTsk,
                    arquivos: resExec.arquivos || [],
                    estado: estadoFinalTarefa
                });
                executouNestaPassada = true;
            } catch (eTsk) {
                console.warn(`[ESTEIRA] Aviso ao executar ${tsk.id_tarefa || tsk.id}: ${eTsk.message}`);
            }
        }

        if (!executouNestaPassada) break;
    }

    try {
        servicoWebhooksSaida.dispararEvento('esteira_concluida', {
            id_projeto: idProjeto,
            total_entregaveis: resultados.length,
            entregaveis: resultados
        });
    } catch (_) {}

    return resultados;
}

const servidor = http.createServer(async (req, res) => {
    let urlLimpa = req.url.split('?')[0];

    // Interceptor global de segurança para sanitização mandatória de respostas JSON
    const originalEnd = res.end;
    res.end = function(chunk, encoding, callback) {
        if (chunk) {
            try {
                const contentType = res.getHeader('Content-Type') || '';
                if (typeof contentType === 'string' && contentType.includes('application/json')) {
                    let str = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
                    str = str.replace(/\uFFFD/g, '')
                             .replace(/AutoPeas/g, 'AutoPeças')
                             .replace(/reestruturao/g, 'reestruturação')
                             .replace(/Presena/g, 'Presença')
                             .replace(/automao/g, 'automação')
                             .replace(/oramento/g, 'orçamento')
                             .replace(/trfego/g, 'tráfego')
                             .replace(/gesto/g, 'gestão')
                             .replace(/silncio/g, 'silêncio')
                             .replace(/ps-proposta/g, 'pós-proposta')
                             .replace(/horrios/g, 'horários')
                             .replace(/udio/g, 'áudio')
                             .replace(/cardpio/g, 'cardápio')
                             .replace(/Liderana/g, 'Liderança')
                             .replace(/Agente 002/g, 'Gabriel Rocha (Coordenador Geral)')
                             .replace(/Agente 02/g, 'Gabriel Rocha (Coordenador Geral)')
                             .replace(/Agente 01/g, 'Lucas Fontana (Triagem)')
                             .replace(/Agente 03/g, 'Rafael Duarte (Dev)')
                             .replace(/Agente 04/g, 'Helena Prado (Design)')
                             .replace(/Agente 05/g, 'Camila Silveira (Atendimento)')
                             .replace(/Agente 06/g, 'Thiago Meireles (Automação)')
                             .replace(/Agente 07/g, 'Matheus Barreto (Inteligência)');
                    chunk = Buffer.from(str, 'utf8');
                    res.setHeader('Content-Length', chunk.length);
                }
            } catch (_) {}
        }
        return originalEnd.call(this, chunk, encoding, callback);
    };

    // CORS Headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-hub-signature-256, x-vide-signature, x-vide-api-key');

    if (req.method === 'OPTIONS') {
        res.writeHead(200);
        return res.end();
    }

    // =========================================================================
    // ROTAS DE API REST OPERACIONAL (BACKEND DA EQUIPE DIGITAL)
    // =========================================================================

    // 0. POST /api/auth/login — Autenticação de Usuários e Emissão de Token JWT
    if (urlLimpa === '/api/auth/login' && req.method === 'POST') {
        try {
            const body = await lerCorpoJson(req);
            const { usuario, senha } = body;
            const resLogin = seguranca.autenticarUsuario(usuario, senha);
            if (!resLogin) {
                res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'Credenciais inválidas.' }));
            }
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify(resLogin));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 0.0.1 GET /api/auth/sessao — Validação silenciosa da sessão JWT ativa
    if (urlLimpa === '/api/auth/sessao' && req.method === 'GET') {
        const auth = seguranca.autenticarRequisicao(req);
        if (!auth.autenticado) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, autenticado: false, erro: 'Sessão expirada ou inválida.' }));
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ sucesso: true, autenticado: true, usuario: auth.usuario }));
    }

    // 0.1 GET /api/status/infraestrutura — Auditoria em Tempo Real de Conexões e Dependências
    if (urlLimpa === '/api/status/infraestrutura' && req.method === 'GET') {
        const diagStorage = storageService.obterDiagnostico();
        const statusDb = await db.testarConexaoRemota();
        const payloadStatus = {
            servidor: {
                status: 'ONLINE',
                host: HOST,
                porta: PORTA,
                ambiente: CONFIG.NODE_ENV,
                url_base: CONFIG.BASE_URL,
                uptime_segundos: Math.round(process.uptime()),
                pid: process.pid
            },
            banco_dados: {
                modo_operação: statusDb.modo,
                conexao_remota_ativa: statusDb.sucesso,
                database_url_configurada: !!CONFIG.DATABASE_URL,
                detalhes: statusDb.sucesso ? `PostgreSQL Ativo: ${statusDb.versao_postgresql}` : statusDb.erro
            },
            armazenamento_arquivos: diagStorage,
            integrações: {
                whatsapp_meta_cloud: {
                    status: (CONFIG.META_WA_PHONE_NUMBER_ID && CONFIG.META_WA_ACCESS_TOKEN) ? 'CREDENCIAS_CONFIGURADAS' : 'AGUARDANDO_CREDENCIAIS_META',
                    phone_number_id_definido: !!CONFIG.META_WA_PHONE_NUMBER_ID,
                    ...whatsAppService.obterStatusIntegracao()
                },
                inteligencia_artificial: iaService.obterStatusProvedor(),
                webhooks_saida: {
                    status: CONFIG.N8N_WEBHOOK_URL ? 'DESTINO_EXTERNO_CONFIGURADO' : 'RETENCAO_LOCAL_HISTORICO',
                    n8n_webhook_url: CONFIG.N8N_WEBHOOK_URL || null,
                    total_disparados: servicoWebhooksSaida.obterHistorico().length
                },
                automacao_n8n: {
                    status: (CONFIG.N8N_URL && !CONFIG.N8N_URL.includes('localhost')) 
                        ? 'CONECTADO_REMOTO' 
                        : (CONFIG.NODE_ENV === 'staging' || CONFIG.NODE_ENV === 'production')
                            ? 'AGUARDANDO_INSTANCIA_N8N_NUVEM'
                            : 'LOCAL_DEV',
                    url_configurada: (CONFIG.N8N_URL && !CONFIG.N8N_URL.includes('localhost'))
                        ? CONFIG.N8N_URL
                        : 'NENHUMA (Aguardando implantação de instância n8n pública na nuvem)',
                    ambiente_execucao: CONFIG.NODE_ENV,
                    webhooks_prontos_para_receber: {
                        triagem_leads: `${CONFIG.BASE_URL}/api/webhook/triagem`,
                        whatsapp_meta: `${CONFIG.BASE_URL}/api/webhook/whatsapp`,
                        status_infra: `${CONFIG.BASE_URL}/api/status/infraestrutura`
                    },
                    instrucoes_integracao: "O backend VIDE está 100% preparado para receber requisições do n8n via POST nos webhooks acima. Quando uma instância n8n pública for provisionada, defina a variável N8N_URL no Render apontando para ela."
                }
            }
        };
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(payloadStatus, null, 2));
    }

    // 0.2 GET /api/catalogo ou /api/solucoes — Catálogo Oficial de Soluções Comerciais VIDE (v1.0)
    if ((urlLimpa === '/api/catalogo' || urlLimpa === '/api/solucoes') && req.method === 'GET') {
        const catalogo = obterCatalogoCompleto();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ sucesso: true, catalogo }));
    }

    // 1. GET /api/projetos — Lista todos os projetos completos com suas tarefas (Autenticação Obrigatória)
    if (urlLimpa === '/api/projetos' && req.method === 'GET') {
        const usuarioAutenticado = exigirAutenticacao(req, res);
        if (!usuarioAutenticado) return;

        if (db.pgPool) {
            try { await db.hidratarDoPostgres(); } catch (_) {}
        }
        const indice = listarProjetos();
        let projetosCompletos = indice.map(p => obterProjetoPorId(p.id_projeto) || db.obterProjeto(p.id_projeto)).filter(Boolean);
        
        if (projetosCompletos.length === 0 && db.pgPool) {
            try {
                const resPg = await db.pgPool.query('SELECT id FROM projetos ORDER BY criado_em DESC');
                projetosCompletos = [];
                for (const row of resPg.rows) {
                    const prj = await db.obterProjetoDoPostgres(row.id);
                    if (prj) projetosCompletos.push(prj);
                }
            } catch (_) {}
        }

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ sucesso: true, projetos: projetosCompletos }));
    }

    // 1.1 POST /api/projetos/novo — Criação de novo projeto comercial da Equipe Digital (Autenticação e RBAC Obrigatórios)
    if (urlLimpa === '/api/projetos/novo' && req.method === 'POST') {
        const usuarioAutenticado = exigirAutenticacao(req, res, ['DIRETOR', 'DIRETORA', 'ADMIN', 'OPERADOR']);
        if (!usuarioAutenticado) return;

        try {
            const body = await lerCorpoJson(req);
            const cliente = (body.empresaContratante || body.empresa_contratante || body.cliente || 'Empresa Cliente Simulada').trim();
            const solicitacao = (body.solicitacao || body.demanda || body.solicitacaoOriginal || '').trim();
            const briefing = (body.briefing || '').trim();
            const prazo = body.prazo || null;
            const frentes = body.frentesComerciais || body.frentes_comerciais || (body.servicoContratado ? [body.servicoContratado] : null);
            const limites = body.limitesTrabalho || body.limites_trabalho || 'Escopo restrito exclusivamente aos itens formalizados na proposta comercial.';
            const entregaveis = body.entregaveis || body.entregaveisEstimados || [];

            if (!solicitacao && !briefing && !frentes) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'Informe a solicitação, o briefing ou as frentes comerciais do projeto.' }));
            }

            const projetoCriado = criarProjetoDemandaComercial({
                empresaContratante: cliente,
                clienteId: body.clienteId || body.cliente_id,
                solicitacaoOriginal: solicitacao || briefing,
                frentesComerciais: frentes,
                escopoProposto: solicitacao || briefing,
                entregaveisEstimados: entregaveis,
                limitesTrabalho: limites,
                prioridade: body.prioridade || 'NORMAL',
                naturezaProjeto: 'SIMULADO'
            });

            if (briefing) {
                projetoCriado.briefing_diretoria = briefing;
                const nomeBriefing = `briefing_inicial_${Date.now()}.md`;
                storageService.salvarArquivo(projetoCriado.id_projeto, 'materiais_cliente', nomeBriefing, Buffer.from(briefing, 'utf-8'));
                if (!projetoCriado.materiais_anexados) projetoCriado.materiais_anexados = [];
                projetoCriado.materiais_anexados.push({
                    nome_arquivo: nomeBriefing,
                    tamanho_bytes: Buffer.byteLength(briefing, 'utf-8'),
                    tipo: 'text/markdown',
                    criado_em: new Date().toISOString(),
                    caminho_relativo: `materiais_cliente/${nomeBriefing}`
                });
                salvarProjeto(projetoCriado);
            }

            if (db.pgPool) await db.sincronizarProjetoCompletoPostgres(projetoCriado);

            res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ 
                sucesso: true, 
                id_projeto: projetoCriado.id_projeto,
                projeto: projetoCriado
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 1.2 POST /api/projetos/:id/anexos — Alimentação da equipe com briefings, imagens e documentos (Autenticação Obrigatória)
    if (urlLimpa.startsWith('/api/projetos/') && urlLimpa.endsWith('/anexos') && req.method === 'POST') {
        const usuarioAutenticado = exigirAutenticacao(req, res, ['DIRETOR', 'DIRETORA', 'ADMIN', 'OPERADOR']);
        if (!usuarioAutenticado) return;

        const idProjeto = decodeURIComponent(urlLimpa.replace('/api/projetos/', '').replace('/anexos', ''));
        try {
            const body = await lerCorpoJson(req);
            let projeto = obterProjetoPorId(idProjeto);
            if (!projeto && db.pgPool) projeto = await db.obterProjetoDoPostgres(idProjeto);
            if (!projeto) {
                res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'Projeto não encontrado.' }));
            }

            if (!projeto.materiais_anexados) projeto.materiais_anexados = [];
            let arquivoInfo = null;

            // Caso A: Arquivo em Base64 ou Texto
            if (body.nome_arquivo && (body.conteudo || body.conteudo_base64)) {
                const nomeArquivo = body.nome_arquivo.replace(/[^a-zA-Z0-9._-]/g, '_');
                const buffer = body.conteudo_base64 
                    ? Buffer.from(body.conteudo_base64, 'base64') 
                    : Buffer.from(body.conteudo, 'utf-8');

                storageService.salvarArquivo(idProjeto, 'materiais_cliente', nomeArquivo, buffer);
                arquivoInfo = {
                    nome_arquivo: nomeArquivo,
                    tamanho_bytes: buffer.length,
                    tipo: body.mimetype || path.extname(nomeArquivo),
                    criado_em: new Date().toISOString(),
                    caminho_relativo: `materiais_cliente/${nomeArquivo}`
                };
                projeto.materiais_anexados.push(arquivoInfo);
                registrarEvento(idProjeto, `Material anexado pela Diretoria: ${nomeArquivo} (${buffer.length} bytes).`);
            }

            // Caso B: Texto de Briefing ou Orientações
            if (body.briefing || body.instrucoes || body.orientacoes) {
                const textoBriefing = body.briefing || body.instrucoes || body.orientacoes;
                projeto.briefing_diretoria = (projeto.briefing_diretoria ? (projeto.briefing_diretoria + '\n\n' + textoBriefing) : textoBriefing);
                const nomeBriefing = `briefing_diretoria_${Date.now()}.md`;
                storageService.salvarArquivo(idProjeto, 'materiais_cliente', nomeBriefing, Buffer.from(textoBriefing, 'utf-8'));
                projeto.materiais_anexados.push({
                    nome_arquivo: nomeBriefing,
                    tamanho_bytes: Buffer.byteLength(textoBriefing, 'utf-8'),
                    tipo: 'text/markdown',
                    criado_em: new Date().toISOString(),
                    caminho_relativo: `materiais_cliente/${nomeBriefing}`
                });
                registrarEvento(idProjeto, `Briefing/Orientação executiva adicionada pela Diretoria.`);
            }

            salvarProjeto(projeto);
            if (db.pgPool) await db.sincronizarProjetoCompletoPostgres(projeto);

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ 
                sucesso: true, 
                mensagem: 'Material incorporado com sucesso ao contexto do projeto.',
                arquivo: arquivoInfo,
                total_materiais: projeto.materiais_anexados.length,
                materiais: projeto.materiais_anexados
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 1.3 POST /api/projetos/:id/diagnostico — Execução do Diagnóstico Comercial VIDE (10 passos) (Autenticação Obrigatória)
    if (urlLimpa.startsWith('/api/projetos/') && urlLimpa.endsWith('/diagnostico') && req.method === 'POST') {
        const usuarioAutenticado = exigirAutenticacao(req, res, ['DIRETOR', 'DIRETORA', 'ADMIN', 'OPERADOR']);
        if (!usuarioAutenticado) return;

        const idProjeto = decodeURIComponent(urlLimpa.replace('/api/projetos/', '').replace('/diagnostico', ''));
        try {
            const body = await lerCorpoJson(req);
            const resultado = await executarDiagnosticoComercialVIDE({
                idProjeto,
                dadosNegocio: body
            });
            const prjAtualizado = obterProjetoPorId(idProjeto);
            if (prjAtualizado && db.pgPool) await db.sincronizarProjetoCompletoPostgres(prjAtualizado);

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: true, diagnostico: resultado }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 1.4 GET /api/projetos/:id/detalhes — Retorna o projeto com estado real dos 7 agentes, materiais e entregas (Autenticação Obrigatória)
    if (urlLimpa.startsWith('/api/projetos/') && urlLimpa.endsWith('/detalhes') && req.method === 'GET') {
        const usuarioAutenticado = exigirAutenticacao(req, res);
        if (!usuarioAutenticado) return;

        const idProjeto = decodeURIComponent(urlLimpa.replace('/api/projetos/', '').replace('/detalhes', ''));
        let projeto = obterProjetoPorId(idProjeto);
        if ((!projeto || !projeto.grafo_tarefas || projeto.grafo_tarefas.length === 0) && db.pgPool) {
            const pPg = await db.obterProjetoDoPostgres(idProjeto);
            if (pPg) {
                projeto = pPg;
                salvarProjeto(projeto);
            }
        }
        if (!projeto) {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Projeto não encontrado.' }));
        }

        const arquivosLocais = storageService.listarArquivosProjeto(idProjeto);
        const arquivosPg = await db.listarArquivosStorage(idProjeto);
        const listaArquivos = Array.from(new Set([
            ...arquivosLocais,
            ...arquivosPg.map(a => (a.caminho_relativo ? a.caminho_relativo.replace(idProjeto + '/', '') : (a.especialista + '/' + a.nome_arquivo)).replace(/\\/g, '/'))
        ]));

        const tarefas = projeto.grafo_tarefas || [];
        const statusAgentes = {
            '01_triagem': { status: 'CONCLUIDO', tarefa: 'Triagem e qualificação comercial' },
            '02_coordenador': { status: projeto.situacao_projeto, tarefa: 'Coordenação e governança operacional' },
            '03_desenvolvedor': tarefas.find(t => (t.especialista || '').toLowerCase().includes('desenvolv')) || { estado: 'NAO_CONTRATADO' },
            '04_branding': tarefas.find(t => (t.especialista || '').toLowerCase().includes('brand')) || { estado: 'NAO_CONTRATADO' },
            '05_atendimento': tarefas.find(t => (t.especialista || '').toLowerCase().includes('atend')) || { estado: 'NAO_CONTRATADO' },
            '06_automacao': tarefas.find(t => (t.especialista || '').toLowerCase().includes('auto')) || { estado: 'NAO_CONTRATADO' },
            '07_inteligencia': tarefas.find(t => (t.especialista || '').toLowerCase().includes('intel')) || { estado: 'NAO_CONTRATADO' }
        };

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({
            sucesso: true,
            id_projeto: idProjeto,
            projeto,
            status_agentes: statusAgentes,
            total_arquivos: listaArquivos.length,
            arquivos: listaArquivos,
            materiais_anexados: projeto.materiais_anexados || [],
            diagnostico_comercial: projeto.diagnostico_comercial || null
        }));
    }

        // =========================================================================
    // ROTAS DO SISTEMA DE BRIEFING E ESTRATÉGIA DA SOLUÇÃO (ETAPA MANDATÓRIA)
    // =========================================================================

    // 1.5 GET /api/projetos/:id/briefing — Obtém estrutura de perguntas e respostas do briefing
    if (urlLimpa.startsWith('/api/projetos/') && urlLimpa.endsWith('/briefing') && req.method === 'GET') {
        const usuarioAutenticado = exigirAutenticacao(req, res);
        if (!usuarioAutenticado) return;

        const idProjeto = decodeURIComponent(urlLimpa.replace('/api/projetos/', '').replace('/briefing', '').trim());
        let projeto = obterProjetoPorId(idProjeto);
        if (!projeto && db.pgPool) projeto = await db.obterProjetoDoPostgres(idProjeto);
        if (!projeto) {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Projeto não encontrado' }));
        }

        garantirDocumentoEstrategicoProjeto(projeto);

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({
            sucesso: true,
            id_projeto: idProjeto,
            briefing: projeto.briefing_estrategico,
            documento_estrategico: projeto.documento_estrategico
        }));
    }

    // 1.6 POST /api/projetos/:id/briefing/responder — Coleta respostas progressivas e sintetiza documento estratégico
    if (urlLimpa.startsWith('/api/projetos/') && urlLimpa.endsWith('/briefing/responder') && req.method === 'POST') {
        const usuarioAutenticado = exigirAutenticacao(req, res, ['DIRETOR', 'DIRETORA', 'ADMIN', 'OPERADOR']);
        if (!usuarioAutenticado) return;

        const idProjeto = decodeURIComponent(urlLimpa.replace('/api/projetos/', '').replace('/briefing/responder', '').trim());
        let projeto = obterProjetoPorId(idProjeto);
        if (!projeto && db.pgPool) projeto = await db.obterProjetoDoPostgres(idProjeto);
        if (!projeto) {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Projeto não encontrado' }));
        }

        try {
            const body = await lerCorpoJson(req);
            garantirDocumentoEstrategicoProjeto(projeto);

            const respostasNovas = body.respostas || {};
            if (!projeto.briefing_estrategico.respostas_coletadas) {
                projeto.briefing_estrategico.respostas_coletadas = {};
            }
            Object.assign(projeto.briefing_estrategico.respostas_coletadas, respostasNovas);
            projeto.briefing_estrategico.etapa_atual = 'ESTRATEGIA_SINTETIZADA';
            projeto.briefing_estrategico.status = 'AGUARDANDO_APROVACAO_DIRETORIA';

            // Sintetiza / atualiza documento estratégico com fidelidade estrita
            const servicoPrincipal = projeto.servico_contratado || (projeto.frentes_comerciais?.[0]) || 'Sites & Landing Pages';
            const novoDoc = sistemaBriefingEstrategico.sintetizarDocumentoEstrategico({
                idProjeto: projeto.id_projeto || projeto.id,
                cliente: projeto.empresa_contratante || projeto.cliente,
                solicitacaoOriginal: projeto.solicitacao_original,
                servicoContratado: servicoPrincipal,
                respostasBriefing: projeto.briefing_estrategico.respostas_coletadas,
                contextoExtra: body.contextoExtra || ''
            });

            projeto.documento_estrategico = novoDoc;
            projeto.briefing_estrategico.documento_estrategico = novoDoc;

            salvarProjeto(projeto);
            if (db.pgPool) await db.sincronizarProjetoCompletoPostgres(projeto);

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                id_projeto: idProjeto,
                briefing: projeto.briefing_estrategico,
                documento_estrategico: projeto.documento_estrategico
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 1.7 GET /api/projetos/:id/documento-estrategico — Obtém o documento estratégico completo e auditável
    if (urlLimpa.startsWith('/api/projetos/') && urlLimpa.endsWith('/documento-estrategico') && req.method === 'GET') {
        const usuarioAutenticado = exigirAutenticacao(req, res);
        if (!usuarioAutenticado) return;

        const idProjeto = decodeURIComponent(urlLimpa.replace('/api/projetos/', '').replace('/documento-estrategico', '').trim());
        let projeto = obterProjetoPorId(idProjeto);
        if (!projeto && db.pgPool) projeto = await db.obterProjetoDoPostgres(idProjeto);
        if (!projeto) {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Projeto não encontrado' }));
        }

        garantirDocumentoEstrategicoProjeto(projeto);

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({
            sucesso: true,
            id_projeto: idProjeto,
            documento_estrategico: projeto.documento_estrategico,
            garantia_fidelidade: projeto.documento_estrategico.garantia_fidelidade_contratada
        }));
    }

    // 1.8 POST /api/projetos/:id/estrategia/aprovar — Homologação executiva da estratégia e liberação da execução
    if (urlLimpa.startsWith('/api/projetos/') && urlLimpa.endsWith('/estrategia/aprovar') && req.method === 'POST') {
        const usuarioAutenticado = exigirAutenticacao(req, res, ['DIRETOR', 'DIRETORA', 'ADMIN', 'OPERADOR']);
        if (!usuarioAutenticado) return;

        const idProjeto = decodeURIComponent(urlLimpa.replace('/api/projetos/', '').replace('/estrategia/aprovar', '').trim());
        let projeto = obterProjetoPorId(idProjeto);
        if (!projeto && db.pgPool) projeto = await db.obterProjetoDoPostgres(idProjeto);
        if (!projeto) {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Projeto não encontrado' }));
        }

        try {
            const body = await lerCorpoJson(req);
            garantirDocumentoEstrategicoProjeto(projeto);

            const responsavel = body.responsavelAprovacao || usuarioAutenticado.nome || 'Douglas Paz — Diretor Executivo';
            const servicoAlvo = projeto.documento_estrategico.garantia_fidelidade_contratada?.servico_contratado_imutavel || projeto.servico_contratado;

            // Validação estrita de fidelidade à contratação
            const valFidelidade = sistemaBriefingEstrategico.validarFidelidadeContratacao(servicoAlvo, projeto.documento_estrategico);
            if (!valFidelidade.valido) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: valFidelidade.motivo }));
            }

            projeto.documento_estrategico.status_aprovacao = 'HOMOLOGADO_DIRETORIA';
            projeto.documento_estrategico.aprovado_por = responsavel;
            projeto.documento_estrategico.data_aprovacao = new Date().toISOString();
            projeto.documento_estrategico.observacao_aprovacao = body.observacao || 'Estratégia e plano de execução formalmente homologados pela Diretoria Executiva VIDE.';

            // Se o projeto ainda estava aguardando autorização, autoriza no sistema de execução
            if (projeto.situacao_projeto === 'AGUARDANDO_AUTORIZACAO_COMERCIAL') {
                projeto = autorizarProjetoSistemaExecucao({
                    idProjeto: projeto.id_projeto || projeto.id,
                    responsavelAprovacao: responsavel,
                    escopoAutorizado: servicoAlvo,
                    observacao: 'Autorizado automaticamente via homologação formal do Documento Estratégico.'
                });
            } else {
                salvarProjeto(projeto);
            }

            if (db.pgPool) await db.sincronizarProjetoCompletoPostgres(projeto);

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                id_projeto: idProjeto,
                documento_estrategico: projeto.documento_estrategico,
                situacao_projeto: projeto.situacao_projeto,
                projeto
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 1.9 POST /api/projetos/:id/estrategia/ajustar — Diretoria solicita ajustes na estratégia antes da execução
    if (urlLimpa.startsWith('/api/projetos/') && urlLimpa.endsWith('/estrategia/ajustar') && req.method === 'POST') {
        const usuarioAutenticado = exigirAutenticacao(req, res, ['DIRETOR', 'DIRETORA', 'ADMIN', 'OPERADOR']);
        if (!usuarioAutenticado) return;

        const idProjeto = decodeURIComponent(urlLimpa.replace('/api/projetos/', '').replace('/estrategia/ajustar', '').trim());
        let projeto = obterProjetoPorId(idProjeto);
        if (!projeto && db.pgPool) projeto = await db.obterProjetoDoPostgres(idProjeto);
        if (!projeto) {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Projeto não encontrado' }));
        }

        try {
            const body = await lerCorpoJson(req);
            garantirDocumentoEstrategicoProjeto(projeto);

            const apontamentos = body.apontamentos || body.ajustes || 'Ajustes solicitados pela Diretoria Executiva.';
            projeto.documento_estrategico.status_aprovacao = 'AJUSTES_SOLICITADOS';
            if (!projeto.documento_estrategico.historico_ajustes) {
                projeto.documento_estrategico.historico_ajustes = [];
            }
            projeto.documento_estrategico.historico_ajustes.push({
                timestamp: new Date().toISOString(),
                autor: usuarioAutenticado.nome || 'Douglas Paz',
                apontamentos
            });

            salvarProjeto(projeto);
            if (db.pgPool) await db.sincronizarProjetoCompletoPostgres(projeto);

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                id_projeto: idProjeto,
                documento_estrategico: projeto.documento_estrategico
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

// 2. GET /api/projetos/:id — Retorna detalhes de um projeto específico com fallback direto no PostgreSQL (Autenticação Obrigatória)
    if (urlLimpa.startsWith('/api/projetos/') && !urlLimpa.includes('/arquivos') && !urlLimpa.includes('/detalhes') && !urlLimpa.includes('/anexos') && !urlLimpa.includes('/diagnostico') && !urlLimpa.includes('/dossie') && !urlLimpa.includes('/briefing') && !urlLimpa.includes('/documento-estrategico') && !urlLimpa.includes('/estrategia') && req.method === 'GET') {
        const usuarioAutenticado = exigirAutenticacao(req, res);
        if (!usuarioAutenticado) return;

        const idProjeto = decodeURIComponent(urlLimpa.replace('/api/projetos/', ''));
        let projeto = obterProjetoPorId(idProjeto);
        if ((!projeto || !projeto.grafo_tarefas || projeto.grafo_tarefas.length === 0) && db.pgPool) {
            const pPg = await db.obterProjetoDoPostgres(idProjeto);
            if (pPg) {
                projeto = pPg;
                salvarProjeto(projeto);
            }
        }
        if (!projeto && db.pgPool) {
            try {
                const rFiles = await db.pgPool.query('SELECT DISTINCT projeto_id FROM arquivos_armazenamento WHERE projeto_id = $1', [idProjeto]);
                if (rFiles.rows.length > 0) {
                    projeto = {
                        id_projeto: idProjeto,
                        id: idProjeto,
                        cliente: 'Cliente Recuperado Storage',
                        situacao_projeto: 'EM_EXECUCAO',
                        autorizacao_comercial: { status: 'AUTORIZADO', servicos_autorizados: ['Escopo Homologado VIDE'] },
                        cronograma: { prioridade: 'NORMAL', criado_em: new Date().toISOString(), atualizado_em: new Date().toISOString() },
                        grafo_tarefas: [],
                        registro_operacional: [{ timestamp: new Date().toISOString(), evento: 'Reidratado a partir do armazenamento durável PostgreSQL.', situacao: 'EM_EXECUCAO' }]
                    };
                    db.tabelas.projetos.set(idProjeto, projeto);
                    salvarProjeto(projeto);
                }
            } catch (_) {}
        }
        if (!projeto) {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Projeto não encontrado' }));
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ sucesso: true, projeto }));
    }

    // 2.1 GET /api/projetos/:id/arquivos — Lista ou recupera arquivos persistidos do projeto no storage (Autenticação Obrigatória)
    if (urlLimpa.startsWith('/api/projetos/') && urlLimpa.includes('/arquivos') && req.method === 'GET') {
        const usuarioAutenticado = exigirAutenticacao(req, res);
        if (!usuarioAutenticado) return;

        const partes = urlLimpa.replace('/api/projetos/', '').split('/arquivos');
        const idProjeto = decodeURIComponent(partes[0]);
        const resto = partes[1] ? decodeURIComponent(partes[1]).replace(/^\//, '') : '';

        // Se for para recuperar o conteúdo de um arquivo específico: /api/projetos/:id/arquivos/:especialista/...
        if (resto && resto.length > 0) {
            const segmentos = resto.split('/');
            const especialista = segmentos[0];
            const nomeArquivo = segmentos.slice(1).join('/');

            const conteudo = await storageService.obterConteudoArquivo(idProjeto, especialista, nomeArquivo);
            if (conteudo === null) {
                res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'Arquivo não encontrado no storage.' }));
            }

            const ext = path.extname(nomeArquivo).toLowerCase();
            const mime = TIPOS_MIME[ext] || 'text/plain; charset=utf-8';
            res.writeHead(200, { 'Content-Type': mime });
            return res.end(conteudo);
        }

        // Listagem de arquivos persistidos
        const arquivosLocais = storageService.listarArquivosProjeto(idProjeto);
        const arquivosPg = await db.listarArquivosStorage(idProjeto);
        const listaUnificada = Array.from(new Set([
            ...arquivosLocais,
            ...arquivosPg.map(a => (a.caminho_relativo ? a.caminho_relativo.replace(idProjeto + '/', '') : (a.especialista + '/' + a.nome_arquivo)).replace(/\\/g, '/'))
        ]));

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ 
            sucesso: true, 
            id_projeto: idProjeto,
            total: listaUnificada.length,
            arquivos: listaUnificada,
            total_arquivos_postgresql: arquivosPg.length,
            arquivos_em_disco: arquivosLocais,
            arquivos_banco_postgresql: arquivosPg.map(a => ({
                id: a.id,
                especialista: a.especialista,
                nome_arquivo: a.nome_arquivo,
                caminho_relativo: a.caminho_relativo,
                mimetype: a.mimetype,
                tamanho_bytes: a.tamanho_bytes,
                atualizado_em: a.atualizado_em
            }))
        }));
    }

    // =========================================================================
    // ROTAS DO SISTEMA DE EXECUÇÃO E ENTREGA DE SERVIÇOS (FRENTES, DAG & SUPERVISÃO)
    // =========================================================================

    // 2.2 POST /api/projetos/autorizar — Autorização comercial formal com delimitação de escopo, frentes, limites e entregáveis
    if (urlLimpa === '/api/projetos/autorizar' && req.method === 'POST') {
        const usuarioAutenticado = exigirAutenticacao(req, res, ['DIRETOR', 'DIRETORA', 'ADMIN', 'OPERADOR']);
        if (!usuarioAutenticado) return;

        try {
            const body = await lerCorpoJson(req);
            const idProjeto = body.idProjeto || body.id_projeto || body.id;
            if (!idProjeto) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'ID do projeto obrigatório.' }));
            }

            const responsavel = body.responsavelAprovacao || body.responsavel_aprovacao || usuarioAutenticado.nome || 'Douglas Paz — Diretor Executivo';
            const frentes = body.frentesComerciais || body.frentes_comerciais;
            const escopo = body.escopoAutorizado || body.escopo_autorizado || body.servicoNome;
            const entregaveis = body.entregaveis;
            const limites = body.limitesTrabalho || body.limites_trabalho;
            const obs = body.observacao;

            const projetoAutorizado = autorizarProjetoSistemaExecucao({
                idProjeto,
                frentesComerciais: frentes,
                escopoAutorizado: escopo,
                entregaveis,
                limitesTrabalho: limites,
                responsavelAprovacao: responsavel,
                observacao: obs
            });

            if (db.pgPool) await db.sincronizarProjetoCompletoPostgres(projetoAutorizado);

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                id_projeto: idProjeto,
                projeto: projetoAutorizado,
                autorizado_por: responsavel,
                frentes: projetoAutorizado.frentes_comerciais,
                total_tarefas: (projetoAutorizado.grafo_tarefas || []).length
            }));
        } catch (e) {
            const status = e.message.includes('não encontrado') ? 404 : 400;
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 2.3 POST /api/projetos/tarefa/executar — Disparo de execução de tarefa pelo agente especialista
    if (urlLimpa === '/api/projetos/tarefa/executar' && req.method === 'POST') {
        const usuarioAutenticado = exigirAutenticacao(req, res, ['DIRETOR', 'DIRETORA', 'ADMIN', 'OPERADOR']);
        if (!usuarioAutenticado) return;

        try {
            const body = await lerCorpoJson(req);
            const idProjeto = body.idProjeto || body.id_projeto;
            const idTarefa = body.idTarefa || body.id_tarefa;

            if (!idProjeto || !idTarefa) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'idProjeto e idTarefa são obrigatórios.' }));
            }

            const resultado = executarTarefaProjeto({
                idProjeto,
                idTarefa,
                inputsAdicionais: body.inputsAdicionais || {},
                usuarioExecucao: usuarioAutenticado.nome || 'Operador VIDE'
            });

            if (db.pgPool && resultado.projeto) await db.sincronizarProjetoCompletoPostgres(resultado.projeto);

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify(resultado));
        } catch (e) {
            let status = 400;
            if (e.message.includes('[BLOQUEIO_AUTORIZACAO_COMERCIAL]')) status = 403;
            else if (e.message.includes('[BLOQUEIO_DEPENDENCIA]')) status = 422;
            else if (e.message.includes('não encontrado')) status = 404;

            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 2.4 POST /api/projetos/tarefa/conferir — Conferência humana: Aprovação ou Rejeição com solicitação de correção
    if (urlLimpa === '/api/projetos/tarefa/conferir' && req.method === 'POST') {
        const usuarioAutenticado = exigirAutenticacao(req, res, ['DIRETOR', 'DIRETORA', 'ADMIN', 'OPERADOR']);
        if (!usuarioAutenticado) return;

        try {
            const body = await lerCorpoJson(req);
            const idProjeto = body.idProjeto || body.id_projeto;
            const idTarefa = body.idTarefa || body.id_tarefa;
            const aprovado = body.aprovado === true || body.criteriosAtendidos === true || (typeof body.decisao === 'string' && (body.decisao.toUpperCase() === 'APROVADA' || body.decisao.toUpperCase() === 'APROVADO'));
            const parecer = body.parecer || body.parecerCoordenador;
            const apontamentos = body.apontamentosCorrecao || body.apontamentos_correcao;

            if (!idProjeto || !idTarefa) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'idProjeto e idTarefa são obrigatórios.' }));
            }

            const resultado = avaliarEntregaTarefa({
                idProjeto,
                idTarefa,
                aprovado,
                parecer,
                apontamentosCorrecao: apontamentos,
                responsavelAvaliacao: usuarioAutenticado.nome || 'Douglas Paz — Diretor Executivo'
            });

            if (db.pgPool && resultado.projeto) await db.sincronizarProjetoCompletoPostgres(resultado.projeto);

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify(resultado));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 2.5 POST /api/projetos/tarefa/corrigir — Reexecução de tarefa após apontamentos de correção
    if (urlLimpa === '/api/projetos/tarefa/corrigir' && req.method === 'POST') {
        const usuarioAutenticado = exigirAutenticacao(req, res, ['DIRETOR', 'DIRETORA', 'ADMIN', 'OPERADOR']);
        if (!usuarioAutenticado) return;

        try {
            const body = await lerCorpoJson(req);
            const idProjeto = body.idProjeto || body.id_projeto;
            const idTarefa = body.idTarefa || body.id_tarefa;
            const instrucoes = body.instrucoesCorrecao || body.instrucoes || 'Ajustes executados conforme parecer.';

            if (!idProjeto || !idTarefa) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'idProjeto e idTarefa são obrigatórios.' }));
            }

            const resultado = executarCorrecaoTarefa({
                idProjeto,
                idTarefa,
                instrucoesCorrecao: instrucoes,
                usuarioExecucao: usuarioAutenticado.nome || 'Especialista em Correção'
            });

            if (db.pgPool && resultado.projeto) await db.sincronizarProjetoCompletoPostgres(resultado.projeto);

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify(resultado));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 2.6 GET /api/projetos/:id/dossie — Dossiê completo e consolidado de execução do projeto
    if (urlLimpa.startsWith('/api/projetos/') && urlLimpa.endsWith('/dossie') && req.method === 'GET') {
        const usuarioAutenticado = exigirAutenticacao(req, res);
        if (!usuarioAutenticado) return;

        const idProjeto = decodeURIComponent(urlLimpa.replace('/api/projetos/', '').replace('/dossie', '').trim());
        let dossie = obterDossieExecucaoProjeto(idProjeto);
        if (!dossie && db.pgPool) {
            const projPg = await db.obterProjetoDoPostgres(idProjeto);
            if (projPg) {
                salvarProjeto(projPg);
                dossie = obterDossieExecucaoProjeto(idProjeto);
            }
        }
        if (!dossie) {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Projeto não encontrado.' }));
        }

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ sucesso: true, dossie }));
    }
    if (urlLimpa === '/api/webhook/triagem' && req.method === 'POST') {
        const ipOrigem = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || '127.0.0.1';
        if (!seguranca.verificarRateLimit(ipOrigem)) {
            res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Muitas requisições. Rate limit excedido.' }));
        }

        try {
            const rawBody = await lerCorpoTexto(req);
            const sigHeader = req.headers['x-vide-signature-256'] || req.headers['x-vide-signature'] || req.headers['x-hub-signature-256'];
            if (sigHeader || process.env.EXIGIR_ASSINATURA_WEBHOOK === 'true') {
                if (!seguranca.validarAssinaturaWebhook(rawBody, sigHeader || '', CONFIG.WEBHOOK_SECRET)) {
                    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ sucesso: false, erro: 'Assinatura HMAC-SHA256 inválida no webhook de triagem.' }));
                }
            }

            const body = rawBody && rawBody.trim() ? JSON.parse(rawBody) : {};
            let solicitacao = body.solicitacaoOriginal || body.solicitacao || body.mensagem || body.texto || '';
            let cenario = body.identificadorCenario || body.cliente || body.nome || 'Lead WhatsApp/Formulário';
            const prazo = body.prazoUrgenciaInformado || body.prazo || null;

            solicitacao = seguranca.sanitizarTexto(solicitacao);
            cenario = seguranca.sanitizarTexto(cenario);

            if (!solicitacao || solicitacao.trim().length < 5) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'Mensagem do lead é obrigatória (mínimo 5 caracteres).' }));
            }

            // Controle de Idempotência e Prevenção de Eventos Duplicados (Janela de 120s)
            const agora = Date.now();
            for (const [k, v] of MAPA_IDEMPOTENCIA_WEBHOOK_TRIAGEM.entries()) {
                if (agora - v.timestamp > 120000) MAPA_IDEMPOTENCIA_WEBHOOK_TRIAGEM.delete(k);
            }
            const chaveIdemp = body.id_evento || body.idempotency_key || `${cenario.toLowerCase()}|${solicitacao.trim().toLowerCase()}`;
            if (MAPA_IDEMPOTENCIA_WEBHOOK_TRIAGEM.has(chaveIdemp)) {
                const anterior = MAPA_IDEMPOTENCIA_WEBHOOK_TRIAGEM.get(chaveIdemp);
                res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({
                    sucesso: true,
                    duplicado: true,
                    motivo: 'Evento duplicado bloqueado pelo controle de idempotência (janela de 120s).',
                    id_demanda: anterior.id_demanda,
                    id_projeto: anterior.id_projeto,
                    resultado: anterior.resultado
                }));
            }

            const forcarPendente = body.forcarPendente === true || body.autorizadoComercialmente === false || body.modoTeste === true;
            const resultado = executarFluxoTriagemParaCoordenador({
                solicitacaoOriginal: solicitacao,
                identificadorCenario: cenario,
                prazoUrgenciaInformado: prazo,
                opcoes: { forcarPendente }
            });

            if (resultado.projeto && db.pgPool) {
                await db.sincronizarProjetoCompletoPostgres(resultado.projeto);
            }

            const idDemandaGerada = resultado.triagem?.id_demanda || resultado.etapa_01_triagem?.idDemanda;
            const idProjetoGerado = resultado.projeto?.id_projeto || resultado.etapa_02_coordenador?.id_projeto;

            MAPA_IDEMPOTENCIA_WEBHOOK_TRIAGEM.set(chaveIdemp, {
                timestamp: agora,
                id_demanda: idDemandaGerada,
                id_projeto: idProjetoGerado,
                resultado
            });

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                duplicado: false,
                resultado,
                id_demanda: idDemandaGerada,
                id_projeto: idProjetoGerado
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 3.1 GET /api/webhook/whatsapp — Handshake de Verificação da Meta Cloud API
    if (urlLimpa === '/api/webhook/whatsapp' && req.method === 'GET') {
        const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
        const query = Object.fromEntries(urlObj.searchParams);
        const challenge = whatsAppService.validarDesafioWebhook(query);
        if (challenge) {
            res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end(challenge);
        }
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Desafio inválido da Meta.');
    }

    // 3.2 POST /api/webhook/whatsapp — Ingestão de Mensagens e Status da Meta Cloud API
    if (urlLimpa === '/api/webhook/whatsapp' && req.method === 'POST') {
        const ipOrigem = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || '127.0.0.1';
        if (!seguranca.verificarRateLimit(ipOrigem)) {
            res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Rate limit excedido.' }));
        }

        try {
            const rawBody = await lerCorpoTexto(req);
            const signature = req.headers['x-hub-signature-256'];
            if (!whatsAppService.validarAssinaturaMeta(rawBody, signature)) {
                res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'Assinatura HMAC inválida da Meta.' }));
            }

            const payloadMeta = JSON.parse(rawBody);
            const eventos = whatsAppService.extrairEventosMeta(payloadMeta);
            const resultadosProcessamento = [];

            for (const msg of eventos.mensagens) {
                const dup = whatsAppService.verificarDuplicidadeMensagem(msg);
                if (dup) {
                    resultadosProcessamento.push({
                        id_meta: msg.id_mensagem_meta,
                        telefone: msg.telefone,
                        duplicada: true,
                        motivo: 'Mensagem WhatsApp repetida ignorada por idempotência (wamid/hash).',
                        projeto_criado: dup.projeto_criado || null,
                        contato: dup.contato || null
                    });
                    continue;
                }

                const contato = whatsAppService.associarContatoComercial(msg);
                // Regra inegociável: Mensagem inbound de WhatsApp NUNCA gera autorização comercial automática
                const resTriagem = executarFluxoTriagemParaCoordenador({
                    solicitacaoOriginal: msg.texto,
                    identificadorCenario: `${contato.nome} (${contato.telefone})`,
                    prazoUrgenciaInformado: null,
                    opcoes: { forcarPendente: true }
                });

                if (resTriagem.projeto && db.pgPool) {
                    await db.sincronizarProjetoCompletoPostgres(resTriagem.projeto);
                }

                const idProjCriado = resTriagem.etapa_02_coordenador?.id_projeto || null;
                whatsAppService.registrarMensagemProcessada(msg, {
                    projeto_criado: idProjCriado,
                    contato
                });

                resultadosProcessamento.push({
                    id_meta: msg.id_mensagem_meta,
                    telefone: msg.telefone,
                    duplicada: false,
                    contato,
                    projeto_criado: idProjCriado,
                    situacao_projeto: resTriagem.etapa_02_coordenador?.situacao_projeto || 'AGUARDANDO_AUTORIZACAO_COMERCIAL'
                });
            }

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                modo_integracao: whatsAppService.obterStatusIntegracao().modo_operacao,
                eventos,
                resultadosProcessamento
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 3.3 POST /api/whatsapp/enviar — Despacho Outbound de Mensagens (Autenticação Obrigatória)
    if (urlLimpa === '/api/whatsapp/enviar' && req.method === 'POST') {
        const usuarioAutenticado = exigirAutenticacao(req, res, ['DIRETOR', 'DIRETORA', 'ADMIN', 'OPERADOR']);
        if (!usuarioAutenticado) return;

        try {
            const body = await lerCorpoJson(req);
            const { to, text, template } = body;
            if (!to || (!text && !template)) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'Destinatário (to) e mensagem/template são obrigatórios.' }));
            }

            const resultadoEnvio = await whatsAppService.enviarMensagem({ to, text, template });
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify(resultadoEnvio));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 3.4 POST /api/webhooks/testar-disparo — Teste e Disparo de Webhook Outbound para n8n ou CRM (Autenticação Obrigatória)
    if (urlLimpa === '/api/webhooks/testar-disparo' && req.method === 'POST') {
        const usuarioAutenticado = exigirAutenticacao(req, res, ['DIRETOR', 'DIRETORA', 'ADMIN', 'OPERADOR']);
        if (!usuarioAutenticado) return;

        try {
            const body = await lerCorpoJson(req);
            const urlDestino = body.url || CONFIG.N8N_WEBHOOK_URL || (CONFIG.N8N_URL ? `${CONFIG.N8N_URL.replace(/\/$/, '')}/webhook/vide-eventos` : null);
            if (!urlDestino) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'URL de destino para disparo do webhook não informada (defina N8N_WEBHOOK_URL).' }));
            }
            const evento = body.evento || 'teste_conexao_n8n';
            const payload = body.dados || { mensagem: 'Validação de Webhook Bidirecional VIDE <-> n8n', timestamp: new Date().toISOString() };
            const resultado = await servicoWebhooksSaida.enviarHttp(
                urlDestino, 
                JSON.stringify({ evento, dados: payload, teste: true }), 
                servicoWebhooksSaida.gerarAssinaturaHmac(JSON.stringify(payload)), 
                'EVT-TESTE', 
                evento
            );
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: resultado.sucesso, resultado, urlDestino }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 3.5 GET /api/webhooks/historico — Auditoria de Disparos de Webhooks de Saída
    if (urlLimpa === '/api/webhooks/historico' && req.method === 'GET') {
        const historico = servicoWebhooksSaida.obterHistorico(50);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ sucesso: true, total: historico.length, historico }));
    }

    // 3.6 GET/POST /api/ia/auditar-7-agentes — Auditoria Completa dos 7 Agentes com IA Generativa (PROTEGIDO)
    if (urlLimpa === '/api/ia/auditar-7-agentes' && (req.method === 'GET' || req.method === 'POST')) {
        // 1. Verificação de Autenticação e Autorização (RBAC de Diretoria)
        const adminAuth = verificarAutenticacaoAdmin(req);
        if (!adminAuth) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ 
                sucesso: false, 
                erro: 'Acesso não autorizado: Auditoria de IA restrita à Diretoria Executiva. Token Bearer JWT de Diretoria obrigatório.' 
            }));
        }

        // 2. Proteção contra Abuso e Excesso de Requisições (Rate Limiter por IP)
        const ipOrigem = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || '127.0.0.1';
        if (!seguranca.verificarRateLimit(ipOrigem)) {
            res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Taxa limite de requisições excedida.' }));
        }

        // 3. Proteção Financeira e de Cota (Cooldown de 30s entre auditorias completas de 7 agentes)
        const agora = Date.now();
        if (ultimaAuditoriaIaTimestamp && (agora - ultimaAuditoriaIaTimestamp < 30000)) {
            const restante = Math.ceil((30000 - (agora - ultimaAuditoriaIaTimestamp)) / 1000);
            res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ 
                sucesso: false, 
                erro: `Cooldown ativo: Uma auditoria completa consome recursos da IA Gemini. Aguarde ${restante}s para uma nova execução.` 
            }));
        }
        ultimaAuditoriaIaTimestamp = agora;

        try {
            const { executarAuditoriaIA7Agentes } = require('./equipe_digital_vide/testes_geracao_ia_7_agentes');
            const relatorio = await executarAuditoriaIA7Agentes();
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: true, relatorio }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 4. POST /api/coordenador/comando ou /api/coordenador/instrucao — Chat e comandos executivos da Diretoria
    if ((urlLimpa === '/api/coordenador/comando' || urlLimpa === '/api/coordenador/instrucao') && req.method === 'POST') {
        const ipOrigem = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || '127.0.0.1';
        if (!seguranca.verificarRateLimit(ipOrigem)) {
            res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Taxa limite de requisições excedida.' }));
        }

        try {
            const body = await lerCorpoJson(req);
            const comando = (body.comando || body.instrucao || '').trim();

            // Comando especial: Diagnóstico do Provedor de IA
            if (comando.toLowerCase() === 'ia' || comando.toLowerCase() === 'status ia') {
                const statusIa = iaService.obterStatusProvedor();
                const resposta = `🤖 **DIAGNÓSTICO DO MOTOR DE INTELIGÊNCIA ARTIFICIAL VIDE**\n\n` +
                    `• **Provedor Ativo:** ${statusIa.provedor}\n` +
                    `• **Modelo:** ${statusIa.modelo}\n` +
                    `• **IA Generativa Ativa:** ${statusIa.ia_generativa_ativa ? 'SIM (LLM Remota)' : 'NÃO (Motor Cognitivo Local VIDE)'}\n` +
                    `• **Status:** ${statusIa.status}\n` +
                    `• **Detalhes:** ${statusIa.detalhes}\n` +
                    (statusIa.motivo_fallback ? `• **Motivo do Fallback:** ${statusIa.motivo_fallback}\n` : '');
                res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: true, resposta, parecer: resposta, dados: statusIa }));
            }

            // Comando especial: Auditoria Completa dos 7 Agentes (Requer autenticação de Diretoria e Cooldown)
            if (comando.toLowerCase() === 'ia auditar' || comando.toLowerCase() === 'auditar ia') {
                const adminAuth = verificarAutenticacaoAdmin(req);
                if (!adminAuth) {
                    const resposta = '🔒 **ACESSO NEGADO:** O disparo da auditoria completa da equipe de IA requer autenticação de Diretoria. Autentique-se com `login douglas VideDouglas#2026` antes de executar este comando.';
                    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ sucesso: false, resposta, parecer: resposta }));
                }

                const agora = Date.now();
                if (ultimaAuditoriaIaTimestamp && (agora - ultimaAuditoriaIaTimestamp < 30000)) {
                    const restante = Math.ceil((30000 - (agora - ultimaAuditoriaIaTimestamp)) / 1000);
                    const resposta = `⏳ **COOLDOWN ATIVO:** Uma auditoria completa da equipe já foi executada recentemente. Aguarde ${restante}s para nova execução.`;
                    res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ sucesso: false, resposta, parecer: resposta }));
                }
                ultimaAuditoriaIaTimestamp = agora;

                const { executarAuditoriaIA7Agentes } = require('./equipe_digital_vide/testes_geracao_ia_7_agentes');
                const relatorio = await executarAuditoriaIA7Agentes();
                let txt = `🧪 **AUDITORIA DOS 7 AGENTES DE IA VIDE**\n\n` +
                    `• **Provedor:** ${relatorio.statusGeral.provedor}\n` +
                    `• **Modelo:** ${relatorio.statusGeral.modelo}\n` +
                    `• **IA Generativa Ativa:** ${relatorio.statusGeral.ia_generativa_ativa ? 'SIM (Google Gemini)' : 'NÃO (Fallback)'}\n` +
                    `• **Testes Aprovados:** ${relatorio.aprovados}/${relatorio.total} (${Math.round((relatorio.aprovados/relatorio.total)*100)}%)\n\n` +
                    `**Detalhes por Agente:**\n`;
                for (const r of (relatorio.resultados || [])) {
                    txt += `• [Agente 0${r.numero} — ${r.agente}]: ${r.resultado} | ${r.provedor} (${r.modelo}) | IA: ${r.ia_generativa_ativa}\n`;
                }
                res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: true, resposta: txt, parecer: txt, dados: relatorio }));
            }

            // Comando especial: Testar disparo de Webhook para n8n
            if (comando.toLowerCase().startsWith('webhook')) {
                const partes = comando.split(' ');
                const urlDestino = partes[1] || CONFIG.N8N_WEBHOOK_URL || (CONFIG.N8N_URL ? `${CONFIG.N8N_URL.replace(/\/$/, '')}/webhook/vide-eventos` : null);
                if (!urlDestino) {
                    const msg = `Sintaxe: webhook <URL_N8N>. Ex: webhook https://n8n.meuservidor.com/webhook/vide`;
                    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ sucesso: false, resposta: msg, parecer: msg }));
                }
                const resDisparo = await servicoWebhooksSaida.enviarHttp(
                    urlDestino, 
                    JSON.stringify({ evento: 'teste_terminal', autor: 'Diretoria Executiva Douglas', timestamp: new Date().toISOString() }), 
                    servicoWebhooksSaida.gerarAssinaturaHmac('teste'), 
                    'EVT-TERM', 
                    'teste_terminal'
                );
                const resposta = resDisparo.sucesso 
                    ? `✅ Webhook disparado com sucesso para [${urlDestino}]! Status HTTP: ${resDisparo.status}`
                    : `⚠️ Tentativa de disparo para [${urlDestino}] registrada: ${resDisparo.erro || 'Status ' + resDisparo.status}`;
                res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: true, resposta, parecer: resposta, dados: resDisparo }));
            }

            const resposta = await interpretarComandoDiretoraComIA(comando);

            // Se o comando disparou a autorização de um projeto, executa autonomamente a esteira dos especialistas
            if (resposta.idProjetoParaExecucao) {
                try {
                    const entregaveis = executarEsteiraCompletaEspecialistas(resposta.idProjetoParaExecucao);
                    const prjPos = obterProjetoPorId(resposta.idProjetoParaExecucao);
                    if (prjPos) await db.sincronizarProjetoCompletoPostgres(prjPos);
                    resposta.entregaveis = entregaveis;
                    resposta.resposta += `\n\n🚀 **Esteira automatizada executada com sucesso!** Todos os especialistas entregaram e homologaram seus ativos físicos com o Coordenador Geral. Total de entregáveis: ${entregaveis.length}.`;
                } catch(eExec) {
                    console.warn('[COORDENADOR] Aviso ao rodar esteira via comando:', eExec.message);
                }
            } else if (resposta.novoProjetoId) {
                const prjNovo = obterProjetoPorId(resposta.novoProjetoId);
                if (prjNovo) await db.sincronizarProjetoCompletoPostgres(prjNovo);
            }

            const payload = {
                ...resposta,
                parecer: resposta.resposta || resposta.mensagem || 'Diretriz processada pelo Coordenador Geral.'
            };
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify(payload));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 4.1 GET /api/equipe/agentes ou /api/agentes — Catálogo da Equipe Digital
    if ((urlLimpa === '/api/equipe/agentes' || urlLimpa === '/api/agentes') && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({
            sucesso: true,
            total: CATALOGO_EQUIPE_DIGITAL.length,
            agentes: CATALOGO_EQUIPE_DIGITAL
        }));
    }

    // 4.2 POST /api/chat/mensagem ou /api/agentes/conversar — Chat Unificado (Coordenador ou Especialistas)
    if ((urlLimpa === '/api/chat/mensagem' || urlLimpa === '/api/agentes/conversar') && req.method === 'POST') {
        const ipOrigem = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || '127.0.0.1';
        if (!seguranca.verificarRateLimit(ipOrigem)) {
            res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Taxa limite de requisições excedida.' }));
        }

        try {
            const body = await lerCorpoJson(req);
            const agenteId = body.agenteId || body.agente_id || 'agente_02_coordenador';
            const mensagem = (body.mensagem || body.comando || body.instrucao || '').trim();
            const idProjeto = body.idProjeto || body.id_projeto || null;

            if (!mensagem) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'A mensagem não pode ser vazia.' }));
            }

            // Se for o Coordenador Geral (Agente 02)
            if (agenteId === 'agente_02_coordenador' || agenteId === '02' || agenteId.includes('coordenador')) {
                const respostaCoord = await interpretarComandoDiretoraComIA(mensagem);
                if (respostaCoord.idProjetoParaExecucao) {
                    try {
                        const entregaveis = executarEsteiraCompletaEspecialistas(respostaCoord.idProjetoParaExecucao);
                        const prjPos = obterProjetoPorId(respostaCoord.idProjetoParaExecucao);
                        if (prjPos && db.pgPool) await db.sincronizarProjetoCompletoPostgres(prjPos);
                        respostaCoord.entregaveis = entregaveis;
                        respostaCoord.resposta += `\n\n🚀 **Esteira automatizada executada com sucesso!** Total de entregáveis: ${entregaveis.length}.`;
                    } catch(eExec) {
                        console.warn('[COORDENADOR] Aviso ao rodar esteira via comando:', eExec.message);
                    }
                }
                const agenteCoord = CATALOGO_EQUIPE_DIGITAL.find(a => a.id === 'agente_02_coordenador');
                res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({
                    sucesso: true,
                    agente: agenteCoord,
                    resposta: respostaCoord.resposta || respostaCoord.mensagem,
                    parecer: respostaCoord.resposta || respostaCoord.mensagem,
                    origem_inteligencia: respostaCoord.origem_inteligencia || null,
                    novoProjetoId: respostaCoord.novoProjetoId || null
                }));
            }

            // Se for um dos 6 especialistas individuais
            const especialista = CATALOGO_EQUIPE_DIGITAL.find(a => a.id === agenteId || a.numero === agenteId);
            if (!especialista) {
                res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'Especialista não encontrado.' }));
            }

            let contextoProjeto = '';
            if (idProjeto) {
                const prj = obterProjetoPorId(idProjeto);
                if (prj) {
                    const tarefasDoAgente = (prj.grafo_tarefas || []).filter(t => 
                        (t.agente_id === agenteId) || 
                        (t.especialista && t.especialista.toLowerCase().includes(especialista.nome.toLowerCase().split(' ')[0]))
                    );
                    contextoProjeto = `\nContexto do Projeto Ativo:\n- Cliente: ${prj.cliente || prj.empresa_contratante}\n- Demanda: ${prj.solicitacao_original}\n- Situação: ${prj.situacao_projeto}\n- Tarefas suas no projeto: ${tarefasDoAgente.length} tarefa(s) atribuída(s)\n`;
                }
            }

            const artigoPronome = especialista.genero === 'F' ? 'a' : 'o';
            const tratamento = especialista.genero === 'F' ? 'uma especialista sênior' : 'um especialista sênior';
            const promptEspecialista = `Você é ${especialista.nome}, ${especialista.papel} da Equipe Digital da VIDE — Sistemas de Crescimento Comercial.
Você está conversando diretamente com Douglas Paz, Diretor Executivo da VIDE.
Sua especialidade: ${especialista.papel}.
O que você faz: ${especialista.o_que_faz}.
${contextoProjeto}
Mensagem de Douglas: "${mensagem}"

Diretrizes obrigatórias de resposta:
1. Responda em português brasileiro de forma executiva, profissional, calorosa, natural e sem qualquer menção robótica de "inteligência artificial" ou "agente". Você é ${especialista.nome}, ${tratamento} que trabalha na equipe de Douglas.
2. Seja prestativo, claro, direto e demonstre autoridade na sua disciplina técnica (${especialista.papel}).
3. Se Douglas apresentar uma dúvida ou pedido na sua especialidade, apresente soluções concretas e passos práticos imediatamente.
4. Se o pedido envolver outras disciplinas (ex: criar um site completo, mexer em anúncios, integrar com WhatsApp de ponta a ponta), responda sobre sua parte e recomende: "Para estruturarmos isso como um projeto completo com os demais membros da equipe, você pode alinhar com o Gabriel Rocha na aba Conversar ou criar um Novo Projeto na aba Projetos."
5. Mantenha o tom de alta governança executiva, tratando Douglas pelo nome.`;

            const chaveIA = especialista.id.includes('triagem') ? 'TRIAGEM' :
                           especialista.id.includes('branding') ? 'BRANDING' :
                           especialista.id.includes('desenvolv') ? 'DESENVOLVEDOR' :
                           especialista.id.includes('atend') ? 'ATENDIMENTO' :
                           especialista.id.includes('auto') ? 'AUTOMACAO' : 'INTELIGENCIA';

            const resIa = await iaService.gerarTextoIA(
                promptEspecialista,
                `Você é o ${especialista.nome} da VIDE. Fale diretamente com o Diretor Executivo com máxima clareza e respeito à governança.`,
                chaveIA
            );

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                agente: especialista,
                resposta: resIa.texto,
                parecer: resIa.texto,
                origem_inteligencia: resIa.metadados
            }));
        } catch (eChat) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: eChat.message }));
        }
    }

    // 5. POST /api/coordenador/aprovar-projeto — Aprovação formal de contratação e execução de esteira (PROTEGIDO)
    if (urlLimpa === '/api/coordenador/aprovar-projeto' && req.method === 'POST') {
        const adminAuth = verificarAutenticacaoAdmin(req);
        if (!adminAuth) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Acesso não autorizado. Token de Diretoria obrigatório.' }));
        }

        try {
            const body = await lerCorpoJson(req);
            const idProjeto = body.idProjeto || body.id_projeto;
            const servicoNome = body.servicoNome || body.servico_nome || 'Escopo Comercial Homologado';
            const projetoAtualizado = autorizarProjetoComercialmente(idProjeto, servicoNome);

            let entregaveis = [];
            if (body.executar_esteira !== false) {
                try {
                    entregaveis = executarEsteiraCompletaEspecialistas(idProjeto);
                } catch(errExec) {
                    console.warn('[COORDENADOR] Aviso ao executar especialistas:', errExec.message);
                }
            }

            const projFinal = obterProjetoPorId(idProjeto) || projetoAtualizado;
            if (projFinal) {
                await db.sincronizarProjetoCompletoPostgres(projFinal);
            }

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                projeto: obterProjetoPorId(idProjeto) || projetoAtualizado,
                entregaveis
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 5.1 POST /api/coordenador/executar-esteira — Disparo explícito dos 7 especialistas (PROTEGIDO)
    if (urlLimpa === '/api/coordenador/executar-esteira' && req.method === 'POST') {
        const adminAuth = verificarAutenticacaoAdmin(req);
        if (!adminAuth) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Acesso não autorizado. Token de Diretoria obrigatório.' }));
        }

        try {
            const body = await lerCorpoJson(req);
            const idProjeto = body.idProjeto || body.id_projeto;
            const entregaveis = executarEsteiraCompletaEspecialistas(idProjeto);
            const prjFinal = obterProjetoPorId(idProjeto);
            if (prjFinal && db.pgPool) await db.sincronizarProjetoCompletoPostgres(prjFinal);
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                id_projeto: idProjeto,
                projeto: prjFinal,
                entregaveis
            }));
        } catch (e) {
            const statusHttp = e.message.includes('[BLOQUEIO_AUTORIZACAO_COMERCIAL]') ? 403 : 500;
            res.writeHead(statusHttp, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 6. POST /api/coordenador/auditar-tarefa — Auditoria e aprovação/pendência de entregas (PROTEGIDO)
    if (urlLimpa === '/api/coordenador/auditar-tarefa' && req.method === 'POST') {
        const adminAuth = verificarAutenticacaoAdmin(req);
        if (!adminAuth) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Acesso não autorizado. Token de Diretoria obrigatório.' }));
        }

        try {
            const body = await lerCorpoJson(req);
            const projetoAtualizado = conferirEntrega({
                idProjeto: body.idProjeto,
                idTarefa: body.idTarefa,
                entregaSubmetida: body.entregaSubmetida || {},
                criteriosAtendidos: body.criteriosAtendidos === true,
                parecerCoordenador: body.parecerCoordenador || 'Auditoria realizada pelo Coordenador Geral.'
            });
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: true, projeto: projetoAtualizado }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // =========================================================================
    // 7. ROTAS DO MOTOR DE INTELIGÊNCIA COMERCIAL (v2.2) — ETAPA 3
    // =========================================================================

    // 7.0 GET /api/motor/empresas — Lista Empresas Ativas no Motor (Contexto e Seletor do Cockpit)
    if (urlLimpa === '/api/motor/empresas' && req.method === 'GET') {
        const auth = seguranca.autenticarRequisicao(req);
        if (!auth.autenticado) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Autenticação necessária para listar empresas.' }));
        }

        try {
            const usuario = auth.usuario;
            let empresas = [];

            if (usuario.clienteId && usuario.papel !== 'DIRETOR' && usuario.papel !== 'DIRETORA' && usuario.papel !== 'ADMIN') {
                const resEmpresa = await servicoMotorInteligencia.pool.query(
                    "SELECT id, nome_fantasia, razao_social, segmento, plano_motor, status, criado_em FROM empresas_motor WHERE id = $1 AND status = 'ATIVO';",
                    [usuario.clienteId]
                );
                empresas = resEmpresa.rows;
            } else {
                const resEmpresas = await servicoMotorInteligencia.pool.query(
                    "SELECT id, nome_fantasia, razao_social, segmento, plano_motor, status, criado_em FROM empresas_motor WHERE status = 'ATIVO' ORDER BY criado_em ASC;"
                );
                empresas = resEmpresas.rows;
            }

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: true, total: empresas.length, empresas }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 7.1 GET /api/motor/dossie/:empresaId — Dossiê Consolidado de Crescimento e Inteligência
    if (urlLimpa.startsWith('/api/motor/dossie/') && req.method === 'GET') {
        const auth = seguranca.autenticarRequisicao(req);
        if (!auth.autenticado) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Autenticação obrigatória para acessar o dossiê executivo.' }));
        }

        const empresaIdParam = decodeURIComponent(urlLimpa.replace('/api/motor/dossie/', '').trim());
        const usuario = auth.usuario;
        let empresaIdEfetivo = empresaIdParam;

        // Se o usuário autenticado for um cliente específico, ele JAMAIS pode acessar dados de outra empresa
        if (usuario.clienteId && usuario.papel !== 'DIRETOR' && usuario.papel !== 'DIRETORA' && usuario.papel !== 'ADMIN') {
            if (empresaIdParam && empresaIdParam !== usuario.clienteId) {
                res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'Acesso negado: Tentativa de violação de fronteira multiempresa.' }));
            }
            empresaIdEfetivo = usuario.clienteId;
        }

        try {
            // Se for Diretoria/Admin e empresaIdParam for 'default' ou 'primeira' ou vazio, buscar primeira empresa ativa
            if (empresaIdEfetivo === 'default' || empresaIdEfetivo === 'primeira' || !empresaIdEfetivo) {
                const resPrimeira = await servicoMotorInteligencia.pool.query(
                    "SELECT id, nome_fantasia FROM empresas_motor WHERE status = 'ATIVO' ORDER BY criado_em ASC LIMIT 1;"
                );
                if (resPrimeira.rows.length === 0) {
                    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ sucesso: false, erro: 'Nenhuma empresa cadastrada no Motor de Inteligência Comercial.' }));
                }
                empresaIdEfetivo = resPrimeira.rows[0].id;
            } else {
                // Valida se empresa existe no banco relacional
                const resExiste = await servicoMotorInteligencia.pool.query(
                    "SELECT id, nome_fantasia FROM empresas_motor WHERE id = $1 AND status = 'ATIVO';",
                    [empresaIdEfetivo]
                );
                if (resExiste.rows.length === 0) {
                    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ sucesso: false, erro: `Empresa ${empresaIdEfetivo} não encontrada no Motor de Inteligência Comercial.` }));
                }
            }

            const dossie = await servicoMotorInteligencia.obterDossieConsolidado(empresaIdEfetivo);
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                empresaId: empresaIdEfetivo,
                dossie
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 7.2 POST /api/motor/diagnostico-7d — Execução do Diagnóstico de Crescimento Dimensional (7D)
    if (urlLimpa === '/api/motor/diagnostico-7d' && req.method === 'POST') {
        const auth = seguranca.autenticarRequisicao(req);
        if (!auth.autenticado) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Autenticação obrigatória para executar diagnóstico 7D.' }));
        }

        try {
            const body = await lerCorpoJson(req);
            const usuario = auth.usuario;
            let empresaId = body.empresaId;

            // Se o usuário não for Diretoria/Admin, forçar empresa do token
            if (usuario.clienteId && usuario.papel !== 'DIRETOR' && usuario.papel !== 'DIRETORA' && usuario.papel !== 'ADMIN') {
                if (empresaId && empresaId !== usuario.clienteId) {
                    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ sucesso: false, erro: 'Acesso negado: Usuário não tem permissão para acionar diagnósticos para outro tenant.' }));
                }
                empresaId = usuario.clienteId;
            }

            if (!empresaId) {
                const resPrimeira = await servicoMotorInteligencia.pool.query(
                    "SELECT id FROM empresas_motor WHERE status = 'ATIVO' ORDER BY criado_em ASC LIMIT 1;"
                );
                if (resPrimeira.rows.length === 0) {
                    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ sucesso: false, erro: 'Nenhuma empresa cadastrada no Motor.' }));
                }
                empresaId = resPrimeira.rows[0].id;
            }

            // Valida existência da empresa
            const checaEmpresa = await servicoMotorInteligencia.pool.query(
                "SELECT id FROM empresas_motor WHERE id = $1 AND status = 'ATIVO';",
                [empresaId]
            );
            if (checaEmpresa.rows.length === 0) {
                res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: `Empresa ${empresaId} não encontrada.` }));
            }

            const dadosNegocio = body.dadosNegocio || body;
            const diagResultado = await servicoMotorInteligencia.executarDiagnosticoCrescimento7D({
                empresaId,
                dadosNegocio
            });

            let mivGerada = null;
            if (body.formularMiv || dadosNegocio.formularMiv || dadosNegocio.observacaoGargalo) {
                try {
                    const scoresMap = diagResultado.scoresDimensoes || {};
                    const listaDim = [
                        { dim: 'COMUNICACAO', score: scoresMap.comunicacao ?? 50 },
                        { dim: 'AQUISICAO', score: scoresMap.aquisição ?? 50 },
                        { dim: 'ATENDIMENTO', score: scoresMap.atendimento ?? 50 },
                        { dim: 'PROCESSO_COMERCIAL', score: scoresMap.processo_comercial ?? 50 },
                        { dim: 'CONVERSAO', score: scoresMap.conversao ?? 50 },
                        { dim: 'ESTRUTURA_DIGITAL', score: scoresMap.estrutura_digital ?? 50 },
                        { dim: 'GESTAO', score: (scoresMap.gestao && scoresMap.gestao.score_total) ?? 50 }
                    ].sort((a, b) => a.score - b.score);
                    const pior = listaDim[0] || { dim: 'CONVERSAO', score: 40 };

                    const titGargalo = body.tituloGargalo || dadosNegocio.tituloGargalo || `Gargalo Crítico em ${pior.dim}`;
                    const descGargalo = body.descricaoGargalo || dadosNegocio.descricaoGargalo || dadosNegocio.observacaoGargalo || `Diagnóstico 7D identificou pontuação crítica (${pior.score}/100) na dimensão ${pior.dim}.`;

                    const gargalo = await servicoMotorInteligencia.cadastrarGargaloEPV({
                        empresaId,
                        diagnosticoId: diagResultado.diagnosticoId,
                        dimensao: pior.dim,
                        titulo: titGargalo,
                        descricao: descGargalo,
                        recorrencia: 0.85,
                        abrangencia: 0.70,
                        severidade: 0.90,
                        esforco: 2,
                        impactoFinanceiro: body.impactoFinanceiro || dadosNegocio.impactoFinanceiro || 15000.00
                    });

                    mivGerada = await servicoMotorInteligencia.formularRecomendacaoMIV({
                        empresaId,
                        gargaloId: gargalo.gargaloId,
                        tituloMiv: body.tituloMiv || dadosNegocio.tituloMiv || `MIV: Intervenção Prioritária em ${pior.dim}`,
                        acaoProposta: body.acaoProposta || dadosNegocio.acaoProposta || `Implantar protocolo de correção e automação para destravar receita na dimensão ${pior.dim}.`,
                        justificativaMiv: `Elimina o principal gargalo comercial identificado na dimensão ${pior.dim}.`,
                        justificativaEficaciaSuficiente: `Menor esforço viável com suficiência causal demonstrada no Diagnóstico 7D.`,
                        produtoCatalogoVide: 'AUTOMACOES'
                    });
                } catch (errMiv) {
                    console.error('[DIAGNOSTICO_7D] Erro ao formular MIV automática:', errMiv.message);
                }
            }

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                empresaId,
                diagnostico: diagResultado,
                miv: mivGerada
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 7.3 POST /api/motor/interacoes — Ingestão de Conversas, Eventos de Funil e Evidências Comerciais
    if (urlLimpa === '/api/motor/interacoes' && req.method === 'POST') {
        const auth = seguranca.autenticarRequisicao(req);
        if (!auth.autenticado) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Autenticação obrigatória para ingestão comercial.' }));
        }

        try {
            const body = await lerCorpoJson(req);
            const usuario = auth.usuario;
            let empresaId = body.empresaId;

            if (usuario.clienteId && usuario.papel !== 'DIRETOR' && usuario.papel !== 'DIRETORA' && usuario.papel !== 'ADMIN') {
                if (empresaId && empresaId !== usuario.clienteId) {
                    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ sucesso: false, erro: 'Acesso negado: Tentativa de ingestão cruzada entre empresas.' }));
                }
                empresaId = usuario.clienteId;
            }

            if (!empresaId) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'empresaId é obrigatório para ingestão de interações.' }));
            }

            // Valida existência da empresa
            const resEmpresa = await servicoMotorInteligencia.pool.query(
                "SELECT id FROM empresas_motor WHERE id = $1 AND status = 'ATIVO';",
                [empresaId]
            );
            if (resEmpresa.rows.length === 0) {
                res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: `Empresa ${empresaId} não encontrada.` }));
            }

            // Validação de canal e conteúdo
            const canal = (body.canal || (body.interacao && body.interacao.canal) || 'WHATSAPP').toUpperCase();
            const canaisValidos = ['WHATSAPP', 'INSTAGRAM', 'SITE', 'TELEFONE', 'EMAIL', 'PRESENCIAL'];
            if (!canaisValidos.includes(canal)) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: `Canal inválido: ${canal}. Canais aceitos: ${canaisValidos.join(', ')}` }));
            }

            const conteudoTexto = (body.conteudoTexto || body.conteudo || (body.interacao && (body.interacao.conteudoTexto || body.interacao.conteudo)) || '').trim();
            if (!conteudoTexto) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'conteudoTexto da interação não pode ser vazio.' }));
            }

            const direcao = (body.direcao || (body.interacao && body.interacao.direcao) || 'ENTRANTE').toUpperCase();
            const sessaoExternaId = body.sessaoExternaId || (body.interacao && body.interacao.sessaoExternaId) || null;
            const idExternoMensagem = body.idExternoMensagem || body.identificadorExterno || (body.interacao && (body.interacao.idExternoMensagem || body.interacao.identificadorExterno)) || null;

            // Deduplicação Relacional de Interação
            if (idExternoMensagem || sessaoExternaId) {
                const dedupe = await servicoMotorInteligencia.comTenant(empresaId, async (client) => {
                    return await client.query(`
                        SELECT id, criado_em FROM interacoes_comerciais 
                        WHERE empresa_id = $1 AND (
                            (sessao_externa_id IS NOT NULL AND sessao_externa_id = $2)
                            OR (metadados->>'id_externo_mensagem' = $3)
                        )
                        LIMIT 1;
                    `, [empresaId, sessaoExternaId, idExternoMensagem]);
                });

                if (dedupe.rows.length > 0) {
                    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({
                        sucesso: true,
                        deduplicado: true,
                        mensagem: 'Interação já registrada anteriormente (deduplicação idempotente).',
                        interacaoId: dedupe.rows[0].id
                    }));
                }
            }

            // Resolução Canônica de Identidade do Contato
            let contatoId = body.contatoId || null;
            if (!contatoId && body.contato) {
                const contatoDados = body.contato;
                const idfs = contatoDados.identificadores || [];
                for (const idf of idfs) {
                    if (idf.tipo && idf.valor) {
                        const resIdf = await servicoMotorInteligencia.comTenant(empresaId, async (client) => {
                            return await client.query(`
                                SELECT contato_id FROM identificadores_contato
                                WHERE empresa_id = $1 AND tipo_identificador = $2 AND valor_identificador = $3
                                LIMIT 1;
                            `, [empresaId, idf.tipo, idf.valor]);
                        });
                        if (resIdf.rows.length > 0) {
                            contatoId = resIdf.rows[0].contato_id;
                            break;
                        }
                    }
                }

                if (!contatoId) {
                    const novoContato = await servicoMotorInteligencia.registrarContatoIdentificado({
                        empresaId,
                        nome: contatoDados.nome || 'Lead Inbound',
                        canalOrigem: canal,
                        baseLegal: contatoDados.baseLegal || 'LEGITIMO_INTERESSE',
                        identificadores: idfs
                    });
                    contatoId = novoContato.id;
                }
            }

            // Grava Interação e Eventos de Jornada
            const metadados = {
                ...(body.metadados || (body.interacao && body.interacao.metadados) || {}),
                id_externo_mensagem: idExternoMensagem,
                ip_origem: req.socket.remoteAddress
            };
            const eventos = body.eventos || body.eventosFunil || [];

            const resInteracao = await servicoMotorInteligencia.registrarInteracaoEEventos({
                empresaId,
                contatoId,
                canal,
                direcao,
                conteudoTexto,
                sessaoExternaId,
                eventos,
                metadados
            });

            // Grava Evidências Factuais (se fornecidas na ingestão)
            let evidenciasCriadas = [];
            if (Array.isArray(body.evidencias) && body.evidencias.length > 0) {
                const listaEvidenciasNormalizada = body.evidencias.map(ev => ({
                    tipoEvidencia: ev.tipoEvidencia || ev.tipo || 'OBJECAO_OU_DEMANDA',
                    trechoFato: ev.trechoFato || ev.descricao || ev.trecho || '',
                    contextoOrigem: ev.contextoOrigem || canal,
                    grauConfiabilidade: ev.grauConfiabilidade || 1.00,
                    registradoPor: ev.registradoPor || 'INGESTAO_REST'
                }));
                evidenciasCriadas = await servicoMotorInteligencia.isolarEvidencias({
                    empresaId,
                    contatoId,
                    interacaoId: resInteracao.interacaoId,
                    listaEvidencias: listaEvidenciasNormalizada
                });
            }

            res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                deduplicado: false,
                interacaoId: resInteracao.interacaoId,
                contatoId,
                eventosRegistrados: resInteracao.eventos.length,
                evidenciasCriadas: evidenciasCriadas.length
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 7.4 POST /api/motor/miv/aprovar — Homologação Executiva Formal de MIV e Despacho de Tarefa
    if (urlLimpa === '/api/motor/miv/aprovar' && req.method === 'POST') {
        const auth = seguranca.autenticarRequisicao(req);
        if (!auth.autenticado) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Acesso não autorizado. Token da Diretoria Executiva obrigatório.' }));
        }

        const usuario = auth.usuario;
        if (usuario.papel !== 'DIRETOR' && usuario.papel !== 'DIRETORA' && usuario.papel !== 'ADMIN') {
            res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Acesso negado: Apenas a Diretoria Executiva possui autoridade para aprovar recomendações MIV.' }));
        }

        try {
            const body = await lerCorpoJson(req);
            const { empresaId, recomendacaoId, despacharTarefa = true, idProjeto = null } = body;

            if (!empresaId || !recomendacaoId) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'empresaId e recomendacaoId são mandatórios.' }));
            }

            // 1. Verificação de Estado e Proteção contra Aprovação Duplicada (Controle de Estado)
            const checagemMiv = await servicoMotorInteligencia.comTenant(empresaId, async (client) => {
                const res = await client.query(`
                    SELECT r.*, g.titulo_gargalo, g.dimensao_afetada, g.epv_score
                    FROM recomendacoes_miv r
                    JOIN gargalos_comerciais g ON g.empresa_id = r.empresa_id AND g.id = r.gargalo_id
                    WHERE r.empresa_id = $1 AND r.id = $2;
                `, [empresaId, recomendacaoId]);
                return res.rows[0] || null;
            });

            if (!checagemMiv) {
                res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: `Recomendação MIV ${recomendacaoId} não encontrada para a empresa informada.` }));
            }

            if (checagemMiv.status_aprovacao === 'APROVADO' || checagemMiv.status_aprovacao === 'EM_EXECUCAO' || checagemMiv.status_aprovacao === 'CONCLUIDO') {
                res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({
                    sucesso: false,
                    erro: `A recomendação MIV já se encontra no status '${checagemMiv.status_aprovacao}'. Operação duplicada rejeitada por governança executiva.`,
                    statusAtual: checagemMiv.status_aprovacao,
                    tarefaVinculada: checagemMiv.tarefa_central_id
                }));
            }

            // 2. Despacho de Tarefas para a Equipe Digital (APENAS APÓS APROVAÇÃO FORMAL)
            let tarefaDespachada = null;
            if (despacharTarefa) {
                const produto = checagemMiv.produto_catalogo_vide || 'AUTOMACOES';
                let agenteId = 'agente_06_automacao';
                let especialista = 'Automação e Integrações';

                if (produto.includes('ATENDIMENTO') || checagemMiv.dimensao_afetada === 'ATENDIMENTO') {
                    agenteId = 'agente_05_atendimento';
                    especialista = 'Atendimento e Vendas';
                } else if (produto.includes('PAGINA') || produto.includes('WEB') || checagemMiv.dimensao_afetada === 'ESTRUTURA_DIGITAL') {
                    agenteId = 'agente_03_desenvolvedor';
                    especialista = 'Desenvolvedor Full-Stack';
                } else if (produto.includes('BRANDING') || checagemMiv.dimensao_afetada === 'COMUNICACAO') {
                    agenteId = 'agente_04_branding_design';
                    especialista = 'Branding e Design';
                }

                // Identifica projeto alvo para vinculação
                let targetProjetoId = idProjeto;
                const activePgPool = servicoMotorInteligencia.pool || db.pgPool;

                if (activePgPool && !targetProjetoId) {
                    try {
                        const resPrj = await activePgPool.query('SELECT id FROM projetos ORDER BY criado_em DESC LIMIT 1;');
                        if (resPrj.rows.length > 0) {
                            targetProjetoId = resPrj.rows[0].id;
                        } else {
                            let cliId = 'cli_vide_padrao';
                            const resCli = await activePgPool.query('SELECT id FROM clientes LIMIT 1;');
                            if (resCli.rows.length > 0) {
                                cliId = resCli.rows[0].id;
                            } else {
                                await activePgPool.query(`
                                    INSERT INTO clientes (id, nome_cliente, email_contato)
                                    VALUES ('cli_vide_padrao', 'Operação Geral VIDE', 'contato@vide.com.br')
                                    ON CONFLICT (id) DO NOTHING;
                                `);
                            }
                            targetProjetoId = 'prj_governanca_miv';
                            await activePgPool.query(`
                                INSERT INTO projetos (id, cliente_id, solicitacao_original, situacao_projeto)
                                VALUES ($1, $2, 'Operações de MIVs Aprovadas pela Diretoria', 'EM_EXECUCAO')
                                ON CONFLICT (id) DO NOTHING;
                            `, [targetProjetoId, cliId]);
                        }
                    } catch (ePrj) {
                        console.warn('[MIV_APROVACAO] Aviso ao resolver projeto:', ePrj.message);
                    }
                }

                if (!targetProjetoId) {
                    const prjs = listarProjetos();
                    if (prjs.length > 0) targetProjetoId = prjs[0].id_projeto;
                }

                const idTarefaNova = `tsk_miv_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
                tarefaDespachada = {
                    id: idTarefaNova,
                    projeto_id: targetProjetoId || 'prj_governanca_miv',
                    agente_id: agenteId,
                    especialista: especialista,
                    titulo: `[MIV APROVADA] ${checagemMiv.titulo_miv}`,
                    descricao: `Intervenção de Eficácia Suficiente homologada pela Diretoria: ${checagemMiv.acao_proposta}. Gargalo: ${checagemMiv.titulo_gargalo} (Score EPV: ${checagemMiv.epv_score}).`,
                    estado: 'PRONTA_PARA_EXECUCAO',
                    criado_em: new Date().toISOString()
                };

                // Persiste no banco de dados legados / PostgreSQL se houver pool
                if (activePgPool && targetProjetoId) {
                    try {
                        await activePgPool.query(`
                            INSERT INTO tarefas (id, projeto_id, agente_id, especialista, titulo, descricao, estado)
                            VALUES ($1, $2, $3, $4, $5, $6, $7)
                            ON CONFLICT (id) DO NOTHING;
                        `, [tarefaDespachada.id, targetProjetoId, tarefaDespachada.agente_id, tarefaDespachada.especialista, tarefaDespachada.titulo, tarefaDespachada.descricao, tarefaDespachada.estado]);
                    } catch (errPg) {
                        console.warn('[MIV_APROVACAO] Aviso ao persistir na tabela tarefas:', errPg.message);
                    }
                }

                db.tabelas.tarefas.set(idTarefaNova, tarefaDespachada);

                if (targetProjetoId) {
                    const prj = obterProjetoPorId(targetProjetoId);
                    if (prj) {
                        if (!prj.grafo_tarefas) prj.grafo_tarefas = [];
                        prj.grafo_tarefas.push({
                            id_tarefa: idTarefaNova,
                            especialista,
                            titulo: tarefaDespachada.titulo,
                            estado: 'PRONTA_PARA_EXECUCAO',
                            descricao: tarefaDespachada.descricao
                        });
                        salvarProjeto(prj);
                        registrarEvento(targetProjetoId, `MIV aprovada pela Diretoria: Tarefa ${idTarefaNova} despachada para ${especialista}.`);
                    }
                }
            }

            // 3. Atualiza Recomendação no Motor (comTenant sob RLS) e grava na Trilha de Auditoria Append-Only
            const mivAprovada = await servicoMotorInteligencia.aprovarRecomendacaoMIV({
                empresaId,
                recomendacaoId,
                usuarioAutorizador: usuario.usuario || 'DIRETOR_DOUGLAS',
                tarefaCentralId: tarefaDespachada ? tarefaDespachada.id : null
            });

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                mensagem: 'Recomendação MIV aprovada com sucesso pela Diretoria e despachada para a equipe digital.',
                recomendacao: mivAprovada,
                tarefaDespachada
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 7.5 GET /api/motor/miv/rastreabilidade/:recomendacaoId — Inspeção Relacional Prévia da MIV
    if (urlLimpa.startsWith('/api/motor/miv/rastreabilidade/') && req.method === 'GET') {
        const auth = seguranca.autenticarRequisicao(req);
        if (!auth.autenticado) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Autenticação obrigatória para inspecionar rastreabilidade.' }));
        }

        const recomendacaoId = decodeURIComponent(urlLimpa.replace('/api/motor/miv/rastreabilidade/', '').trim());
        const usuario = auth.usuario;

        // Extrai empresaId dos parâmetros da query ou header
        const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
        let empresaId = urlObj.searchParams.get('empresaId');

        if (usuario.clienteId && usuario.papel !== 'DIRETOR' && usuario.papel !== 'DIRETORA' && usuario.papel !== 'ADMIN') {
            if (empresaId && empresaId !== usuario.clienteId) {
                res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'Acesso negado: Tentativa de violação multiempresa.' }));
            }
            empresaId = usuario.clienteId;
        }

        if (!empresaId) {
            // Se a diretoria não passou a empresa, resolve pelo próprio ID da recomendação
            try {
                const resBusca = await servicoMotorInteligencia.pool.query(
                    'SELECT empresa_id FROM recomendacoes_miv WHERE id = $1 LIMIT 1;',
                    [recomendacaoId]
                );
                if (resBusca.rows.length > 0) {
                    empresaId = resBusca.rows[0].empresa_id;
                }
            } catch (_) {}
        }

        if (!empresaId) {
            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'empresaId é obrigatório para consultar a rastreabilidade.' }));
        }

        try {
            const cadeia = await servicoMotorInteligencia.obterRastreabilidadeRecomendacao({
                empresaId,
                recomendacaoId
            });

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                recomendacaoId,
                empresaId,
                totalElos: cadeia.length,
                rastreabilidade: cadeia
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 7.6 POST /api/motor/investigacao-causal — Investigação Causal Formal com Rigor Epistemológico
    if (urlLimpa === '/api/motor/investigacao-causal' && req.method === 'POST') {
        const auth = seguranca.autenticarRequisicao(req);
        if (!auth.autenticado) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Autenticação obrigatória para submeter investigação causal.' }));
        }

        try {
            const body = await lerCorpoJson(req);
            const usuario = auth.usuario;
            let empresaId = body.empresaId;

            if (usuario.clienteId && usuario.papel !== 'DIRETOR' && usuario.papel !== 'DIRETORA' && usuario.papel !== 'ADMIN') {
                if (empresaId && empresaId !== usuario.clienteId) {
                    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ sucesso: false, erro: 'Acesso negado: Tentativa de violação multiempresa.' }));
                }
                empresaId = usuario.clienteId;
            }

            if (!empresaId || !body.enunciadoHipotese) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'empresaId e enunciadoHipotese são obrigatórios.' }));
            }

            const resultado = await servicoMotorInteligencia.investigarCausaRaiz({
                empresaId,
                padraoId: body.padraoId || null,
                enunciadoHipotese: body.enunciadoHipotese,
                causaRaizProvavel: body.causaRaizProvavel || 'Causa raiz sob apuração',
                nivelConfianca: body.nivelConfianca || 0.75,
                tipoInvestigacao: body.tipoInvestigacao || 'HIPOTESE_CAUSAL',
                evidenciasIds: body.evidenciasIds || [],
                evidenciasConflitantes: body.evidenciasConflitantes || null,
                metodoInvestigacao: body.metodoInvestigacao || 'ANÁLISE_CONVERSACIONAL_E_FUNIL'
            });

            res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                empresaId,
                investigacao: resultado
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 7.7 POST /api/motor/aprendizado/avaliar — Registro de Feedback Loop e Aprendizado Contínuo MIV
    if (urlLimpa === '/api/motor/aprendizado/avaliar' && req.method === 'POST') {
        const auth = seguranca.autenticarRequisicao(req);
        if (!auth.autenticado) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Autenticação obrigatória para avaliar aprendizados MIV.' }));
        }

        try {
            const body = await lerCorpoJson(req);
            const usuario = auth.usuario;
            let empresaId = body.empresaId;

            if (usuario.clienteId && usuario.papel !== 'DIRETOR' && usuario.papel !== 'DIRETORA' && usuario.papel !== 'ADMIN') {
                if (empresaId && empresaId !== usuario.clienteId) {
                    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ sucesso: false, erro: 'Acesso negado: Tentativa de violação multiempresa.' }));
                }
                empresaId = usuario.clienteId;
            }

            if (!empresaId || !body.mivId || !body.statusAprendizado || !body.resultadoObservado) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'empresaId, mivId, statusAprendizado e resultadoObservado são campos obrigatórios.' }));
            }

            const aprendizado = await servicoMotorInteligencia.registrarAvaliacaoAprendizadoMIV({
                empresaId,
                mivId: body.mivId,
                indicadorBaseline: body.indicadorBaseline !== undefined ? body.indicadorBaseline : null,
                indicadorPos: body.indicadorPos !== undefined ? body.indicadorPos : null,
                unidadeMedida: body.unidadeMedida || '%',
                resultadoObservado: body.resultadoObservado,
                statusAprendizado: body.statusAprendizado,
                gapEsperadoVsRealizado: body.gapEsperadoVsRealizado || null,
                aprendizadosConsolidados: body.aprendizadosConsolidados || 'Aprendizado registrado para evolução contínua da inteligência comercial.',
                necessidadeNovaInvestigacao: Boolean(body.necessidadeNovaInvestigacao),
                hipoteseRevisada: body.hipoteseRevisada || null
            });

            res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                empresaId,
                aprendizado
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 7.8 GET /api/motor/aprendizados/:empresaId — Histórico de Aprendizados da Empresa
    if (urlLimpa.startsWith('/api/motor/aprendizados/') && req.method === 'GET') {
        const auth = seguranca.autenticarRequisicao(req);
        if (!auth.autenticado) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Autenticação obrigatória para consultar aprendizados.' }));
        }

        const empresaIdParam = decodeURIComponent(urlLimpa.replace('/api/motor/aprendizados/', '').trim());
        const usuario = auth.usuario;
        let empresaIdEfetivo = empresaIdParam;

        if (usuario.clienteId && usuario.papel !== 'DIRETOR' && usuario.papel !== 'DIRETORA' && usuario.papel !== 'ADMIN') {
            if (empresaIdParam && empresaIdParam !== usuario.clienteId) {
                res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'Acesso negado: Tentativa de violação multiempresa.' }));
            }
            empresaIdEfetivo = usuario.clienteId;
        }

        if (!empresaIdEfetivo) {
            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'empresaId é obrigatório na URL.' }));
        }

        try {
            const aprendizados = await servicoMotorInteligencia.listarAprendizadosEmpresa(empresaIdEfetivo);
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                empresaId: empresaIdEfetivo,
                total: aprendizados.length,
                aprendizados
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 7.9 POST /api/motor/ingestao/lote — Ingestão de Lote Comercial Multi-Fonte (CSV, XLSX, Form, APIs)
    if (urlLimpa === '/api/motor/ingestao/lote' && req.method === 'POST') {
        const auth = seguranca.autenticarRequisicao(req);
        if (!auth.autenticado) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Autenticação obrigatória para ingestão de dados comerciais.' }));
        }

        try {
            const corpo = await lerCorpoJson(req);
            const usuario = auth.usuario;
            let empresaIdEfetivo = corpo.empresaId;

            if (usuario.clienteId && usuario.papel !== 'DIRETOR' && usuario.papel !== 'DIRETORA' && usuario.papel !== 'ADMIN') {
                if (corpo.empresaId && corpo.empresaId !== usuario.clienteId) {
                    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ sucesso: false, erro: 'Acesso negado: Ingestão restrita à própria empresa do usuário autenticado.' }));
                }
                empresaIdEfetivo = usuario.clienteId;
            }

            if (!empresaIdEfetivo) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'empresaId é obrigatório no corpo da requisição.' }));
            }

            if (corpo.carga === undefined || corpo.carga === null) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'Campo "carga" é obrigatório para ingestão comercial.' }));
            }

            const resultado = await servicoIngestaoComercial.ingestarLoteComercial({
                empresaId: empresaIdEfetivo,
                fonteOrigem: corpo.fonteOrigem || 'IMPORTACAO_CSV',
                nomeArquivo: corpo.nomeArquivo || null,
                carga: corpo.carga,
                tipoExplicitado: corpo.tipoExplicitado || null,
                naturezaDado: corpo.naturezaDado || 'IMPORTADO',
                metadadosAdicionais: corpo.metadadosAdicionais || {}
            });

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify(resultado));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 7.10 GET /api/motor/ingestao/lotes/:empresaId — Histórico de Lotes de Ingestão da Empresa
    if (urlLimpa.startsWith('/api/motor/ingestao/lotes/') && req.method === 'GET') {
        const auth = seguranca.autenticarRequisicao(req);
        if (!auth.autenticado) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Autenticação obrigatória para consultar lotes de ingestão.' }));
        }

        const empresaIdParam = decodeURIComponent(urlLimpa.replace('/api/motor/ingestao/lotes/', '').trim());
        const usuario = auth.usuario;
        let empresaIdEfetivo = empresaIdParam;

        if (usuario.clienteId && usuario.papel !== 'DIRETOR' && usuario.papel !== 'DIRETORA' && usuario.papel !== 'ADMIN') {
            if (empresaIdParam && empresaIdParam !== usuario.clienteId) {
                res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'Acesso negado: Tentativa de violação multiempresa.' }));
            }
            empresaIdEfetivo = usuario.clienteId;
        }

        if (!empresaIdEfetivo) {
            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'empresaId é obrigatório na URL.' }));
        }

        try {
            const lotes = await servicoIngestaoComercial.listarLotesPorEmpresa(empresaIdEfetivo);
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                sucesso: true,
                empresaId: empresaIdEfetivo,
                total: lotes.length,
                lotes
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 7.11 GET /api/motor/ingestao/lote/:loteId — Detalhes do Lote e Itens Estagiados
    if (urlLimpa.startsWith('/api/motor/ingestao/lote/') && req.method === 'GET') {
        const auth = seguranca.autenticarRequisicao(req);
        if (!auth.autenticado) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Autenticação obrigatória para consultar detalhes do lote.' }));
        }

        const loteId = decodeURIComponent(urlLimpa.replace('/api/motor/ingestao/lote/', '').trim());
        const usuario = auth.usuario;
        const queryParams = new URL(req.url, `http://${req.headers.host || 'localhost'}`).searchParams;
        let empresaIdEfetivo = queryParams.get('empresaId') || usuario.clienteId;

        if (usuario.clienteId && usuario.papel !== 'DIRETOR' && usuario.papel !== 'DIRETORA' && usuario.papel !== 'ADMIN') {
            empresaIdEfetivo = usuario.clienteId;
        }

        if (!empresaIdEfetivo) {
            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'empresaId é obrigatório via query param (?empresaId=...) ou token.' }));
        }

        try {
            const detalhes = await servicoIngestaoComercial.obterDetalhesLote(empresaIdEfetivo, loteId);
            if (!detalhes) {
                res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'Lote de ingestão não encontrado para esta empresa.' }));
            }
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: true, ...detalhes }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // 7.12 POST /api/motor/ingestao/processar-motor — Disparo do Pipeline Analítico a partir do Lote
    if (urlLimpa === '/api/motor/ingestao/processar-motor' && req.method === 'POST') {
        const auth = seguranca.autenticarRequisicao(req);
        if (!auth.autenticado) {
            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: 'Autenticação obrigatória para processar lote no motor.' }));
        }

        try {
            const corpo = await lerCorpoJson(req);
            const usuario = auth.usuario;
            let empresaIdEfetivo = corpo.empresaId;

            if (usuario.clienteId && usuario.papel !== 'DIRETOR' && usuario.papel !== 'DIRETORA' && usuario.papel !== 'ADMIN') {
                if (corpo.empresaId && corpo.empresaId !== usuario.clienteId) {
                    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ sucesso: false, erro: 'Acesso negado: Tentativa de violação multiempresa.' }));
                }
                empresaIdEfetivo = usuario.clienteId;
            }

            if (!empresaIdEfetivo || !corpo.loteId) {
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ sucesso: false, erro: 'empresaId e loteId são obrigatórios no corpo da requisição.' }));
            }

            const resultado = await servicoIngestaoComercial.processarLoteNoMotor({
                empresaId: empresaIdEfetivo,
                loteId: corpo.loteId,
                dadosOperacionaisComplementares: corpo.dadosOperacionaisComplementares || {}
            });

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify(resultado));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ sucesso: false, erro: e.message }));
        }
    }

    // =========================================================================
    // REDIRECIONAMENTOS DE NAVEGAÇÃO INTELIGENTES
    // =========================================================================
    if (urlLimpa === '/' || urlLimpa === '') {
        if (fs.existsSync(path.join(DIRETORIO_RAIZ, '01_SITE_OFICIAL_LANDING_PAGE', 'index.html'))) {
            res.writeHead(302, { 'Location': '/01_SITE_OFICIAL_LANDING_PAGE/index.html' });
        } else if (fs.existsSync(path.join(DIRETORIO_RAIZ, 'index.html'))) {
            res.writeHead(302, { 'Location': '/index.html' });
        } else {
            res.writeHead(302, { 'Location': '/landing_page/index.html' });
        }
        return res.end();
    }

    if (urlLimpa === '/central' || urlLimpa === '/central/') {
        if (fs.existsSync(path.join(DIRETORIO_RAIZ, 'central_de_comando.html'))) {
            res.writeHead(302, { 'Location': '/central_de_comando.html' });
        } else if (fs.existsSync(path.join(DIRETORIO_RAIZ, '02_PAINEL_E_FERRAMENTA_INTERNA', 'central_de_comando.html'))) {
            res.writeHead(302, { 'Location': '/painel_interno/central_de_comando.html' });
        } else {
            res.writeHead(302, { 'Location': '/central_de_comando.html' });
        }
        return res.end();
    }

    if (urlLimpa === '/painel' || urlLimpa === '/painel/' || urlLimpa === '/console') {
        if (fs.existsSync(path.join(DIRETORIO_RAIZ, 'central_de_comando.html'))) {
            res.writeHead(302, { 'Location': '/central_de_comando.html' });
        } else if (fs.existsSync(path.join(DIRETORIO_RAIZ, '02_PAINEL_E_FERRAMENTA_INTERNA', 'index.html'))) {
            res.writeHead(302, { 'Location': '/02_PAINEL_E_FERRAMENTA_INTERNA/index.html' });
        } else {
            res.writeHead(302, { 'Location': '/index.html' });
        }
        return res.end();
    }

    // =========================================================================
    // SERVIÇO DE ARQUIVOS ESTÁTICOS COM MAPEAMENTO TRANSPARENTE
    // =========================================================================
    let caminhoArquivo = path.join(DIRETORIO_RAIZ, decodeURIComponent(urlLimpa));

    // Fallbacks para manter total compatibilidade de URLs
    if (!fs.existsSync(caminhoArquivo)) {
        if (urlLimpa.startsWith('/landing_page/')) {
            const rel = urlLimpa.replace('/landing_page/', '');
            caminhoArquivo = path.join(DIRETORIO_RAIZ, rel);
            if (!fs.existsSync(caminhoArquivo)) {
                caminhoArquivo = path.join(DIRETORIO_RAIZ, '01_SITE_OFICIAL_LANDING_PAGE', rel);
            }
        } else if (urlLimpa.startsWith('/painel_interno/')) {
            const rel = urlLimpa.replace('/painel_interno/', '');
            caminhoArquivo = path.join(DIRETORIO_RAIZ, rel);
            if (!fs.existsSync(caminhoArquivo)) {
                caminhoArquivo = path.join(DIRETORIO_RAIZ, '02_PAINEL_E_FERRAMENTA_INTERNA', rel);
            }
        } else if (urlLimpa.startsWith('/assets/')) {
            const rel = urlLimpa.replace('/assets/', '');
            caminhoArquivo = path.join(DIRETORIO_RAIZ, 'assets', rel);
            if (!fs.existsSync(caminhoArquivo)) {
                caminhoArquivo = path.join(DIRETORIO_RAIZ, rel);
            }
        } else if (urlLimpa.startsWith('/js/')) {
            const rel = urlLimpa.replace('/js/', '');
            caminhoArquivo = path.join(DIRETORIO_RAIZ, rel);
        }
    }

    if (fs.existsSync(caminhoArquivo) && fs.statSync(caminhoArquivo).isDirectory()) {
        caminhoArquivo = path.join(caminhoArquivo, 'index.html');
    }

    if (!fs.existsSync(caminhoArquivo)) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(`<h1>404 - Arquivo Não Encontrado</h1><p>${urlLimpa}</p>`);
    }

    const extensao = path.extname(caminhoArquivo).toLowerCase();
    const tipoMime = TIPOS_MIME[extensao] || 'application/octet-stream';

    try {
        const conteudo = fs.readFileSync(caminhoArquivo);
        res.writeHead(200, { 'Content-Type': tipoMime });
        res.end(conteudo);
    } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Erro interno ao ler arquivo: ' + err.message);
    }
});

servidor.listen(PORTA, HOST, async () => {
    console.log(`[VIDE] Servidor Operacional Ativo em: http://${HOST}:${PORTA}`);
    console.log(`[VIDE] URL Base do Sistema: ${CONFIG.BASE_URL}`);
    console.log(`[VIDE] Painel Interno Privado: ${CONFIG.BASE_URL}/painel`);
    console.log(`[VIDE] Landing Page Oficial: ${CONFIG.BASE_URL}/`);
    console.log(`[VIDE] API REST & Webhook n8n prontos em: ${CONFIG.BASE_URL}/api/`);
    try {
        if (db.pgPool) {
            try {
                await db.pgPool.query(`
                    UPDATE projetos SET cliente = REPLACE(cliente, 'AutoPeas', 'AutoPeças'), empresa_contratante = REPLACE(empresa_contratante, 'AutoPeas', 'AutoPeças') WHERE cliente LIKE '%AutoPe%' OR empresa_contratante LIKE '%AutoPe%';
                    UPDATE empresas SET nome = REPLACE(nome, 'AutoPeas', 'AutoPeças') WHERE nome LIKE '%AutoPe%';
                    UPDATE tarefas SET titulo = REPLACE(REPLACE(titulo, 'AutoPeas', 'AutoPeças'), '\uFFFD', ''), descricao = REPLACE(REPLACE(descricao, 'AutoPeas', 'AutoPeças'), '\uFFFD', '');
                    UPDATE hipoteses_causais SET enunciado_hipotese = REPLACE(REPLACE(enunciado_hipotese, 'silncio', 'silêncio'), 'ps-proposta', 'pós-proposta'), causa_raiz_provavel = REPLACE(REPLACE(causa_raiz_provavel, 'horrios', 'horários'), 'automao', 'automação');
                    UPDATE aprendizados_miv SET titulo_miv = REPLACE(REPLACE(titulo_miv, 'udio', 'áudio'), 'cardpio', 'cardápio');
                `);
                console.log('[VIDE] Limpeza de dados em PostgreSQL executada com sucesso.');
            } catch (_) {}
        }
        await db.hidratarDoPostgres();
        console.log('[VIDE] Hidratação relacional pós-boot concluída.');
    } catch (_) {}
});

module.exports = { servidor };
