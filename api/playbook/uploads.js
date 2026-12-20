
import admin from "firebase-admin";

const PLAYBOOK_API = "https://api.playbook.com/v1";
const ORGANIZACAO = "klikpay";
const PASTA_PRODUTOS = "Hu3CLTvmHHUM6cqZXA5axsLa";

const LIMITE_IMAGEM = 4 * 1024 * 1024;
const LIMITE_PDF = 4 * 1024 * 1024;

export const config = {
  api: {
    bodyParser: false
  }
};

function iniciarFirebase() {
  if (admin.apps.length) return admin.app();

  const credenciais = JSON.parse(
    process.env.FIREBASE_SERVICE_ACCOUNT
  );

  return admin.initializeApp({
    credential: admin.credential.cert(credenciais)
  });
}

async function autenticar(req) {
  const autorizacao = req.headers.authorization;

  if (!autorizacao?.startsWith("Bearer ")) {
    throw new Error("AUTH_REQUIRED");
  }

  iniciarFirebase();

  return admin.auth().verifyIdToken(
    autorizacao.substring(7)
  );
}

function obterTokenPlaybook() {
  const token = process.env.PLAYBOOK_API_TOKEN;

  if (!token) throw new Error("PLAYBOOK_CONFIG");

  return token;
}

function validarFicheiro(tipo, tamanho) {
  if (
    typeof tipo !== "string" ||
    !Number.isInteger(tamanho) ||
    tamanho <= 0
  ) {
    return false;
  }

  if (tipo.startsWith("image/")) {
    return tamanho <= LIMITE_IMAGEM;
  }

  if (tipo === "application/pdf") {
    return tamanho <= LIMITE_PDF;
  }

  return false;
}

function mensagemLimite(tipo) {
  if (tipo === "application/pdf") {
    return "O PDF não pode ultrapassar 4 MB.";
  }

  if (tipo?.startsWith("image/")) {
    return "A imagem não pode ultrapassar 4 MB.";
  }

  return "Formato não permitido. Envia uma imagem ou PDF.";
}

async function lerCorpo(req, limite) {
  const partes = [];
  let tamanho = 0;

  for await (const parte of req) {
    tamanho += parte.length;

    if (tamanho > limite) {
      throw new Error("FILE_TOO_LARGE");
    }

    partes.push(parte);
  }

  return Buffer.concat(partes);
}

function obterParametros(req) {
  const url = new URL(
    req.url,
    `https://${req.headers.host || "localhost"}`
  );

  return url.searchParams;
}

async function lerResposta(resposta) {
  const texto = await resposta.text();

  try {
    return texto ? JSON.parse(texto) : {};
  } catch {
    return { mensagem: texto };
  }
}

async function playbookPOST(token, endpoint, dados) {
  const resposta = await fetch(
    `${PLAYBOOK_API}/${ORGANIZACAO}/assets/${endpoint}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        asset: dados
      })
    }
  );

  const resultado = await lerResposta(resposta);

  if (!resposta.ok) {
    console.error("Erro Playbook:", resultado);
    throw new Error("PLAYBOOK_ERROR");
  }

  return resultado.data;
}

async function playbookGET(token, assetToken) {
  const resposta = await fetch(
    `${PLAYBOOK_API}/${ORGANIZACAO}/assets/${encodeURIComponent(assetToken)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json"
      }
    }
  );

  const resultado = await lerResposta(resposta);

  if (!resposta.ok) {
    console.error("Erro Playbook:", resultado);
    throw new Error("PLAYBOOK_ERROR");
  }

  return resultado.data;
}

// Envia o ficheiro do Vercel para o GCS do Playbook.
async function enviarParaPlaybook(dados, ficheiro, tipo) {
  if (
    !dados?.upload_url ||
    !dados?.signed_gcs_id
  ) {
    console.error("Resposta prepare inválida:", dados);
    throw new Error("UPLOAD_PREPARE_INVALIDO");
  }

  if (
    dados.storage_provider &&
    dados.storage_provider !== "gcs"
  ) {
    throw new Error("STORAGE_NAO_SUPORTADO");
  }

  // Primeira fase: iniciar sessão de transferência.
  const headersInicio = {
    "x-goog-resumable": "start",
    "Content-Type": tipo
  };

  // Repetir exatamente os metadados assinados pelo Playbook.
  if (dados.extension) {
    headersInicio["x-goog-meta-extension"] =
      dados.extension;
  }

  if (dados.encrypted_organization_metadata) {
    headersInicio[
      "x-goog-meta-encrypted-organization-metadata"
    ] = dados.encrypted_organization_metadata;
  }

  const inicio = await fetch(dados.upload_url, {
    method: "POST",
    headers: headersInicio,
    redirect: "manual"
  });

  if (!inicio.ok) {
    console.error(
      "Falha ao iniciar GCS:",
      inicio.status,
      await inicio.text()
    );

    throw new Error("GCS_INICIO_FALHOU");
  }

  const enderecoSessao = inicio.headers.get("location");

  if (!enderecoSessao) {
    throw new Error("GCS_SESSAO_NAO_ENCONTRADA");
  }

  // Segunda fase: enviar os bytes do ficheiro.
  const envio = await fetch(enderecoSessao, {
    method: "PUT",
    headers: {
      "Content-Type": "text/plain",
      "Content-Range": `bytes 0-${ficheiro.length - 1}/${ficheiro.length}`
    },
    body: ficheiro
  });

  if (!envio.ok) {
    console.error(
      "Falha ao enviar ficheiro:",
      envio.status,
      await envio.text()
    );

    throw new Error("GCS_ENVIO_FALHOU");
  }
}

// Upload completo numa única chamada ao Vercel.
async function fazerUpload(req, res) {
  await autenticar(req);

  const parametros = obterParametros(req);

  const title = parametros.get("title");
  const media_type = parametros.get("media_type");

  if (
    !title ||
    !media_type ||
    !validarFicheiro(media_type, 1)
  ) {
    return res.status(400).json({
      erro: "Nome ou formato do ficheiro inválido."
    });
  }

  const limite = media_type.startsWith("image/")
    ? LIMITE_IMAGEM
    : LIMITE_PDF;

  const ficheiro = await lerCorpo(req, limite);

  if (!validarFicheiro(media_type, ficheiro.length)) {
    return res.status(400).json({
      erro: mensagemLimite(media_type)
    });
  }

  const token = obterTokenPlaybook();

  // 1. Preparar o upload.
  const dados = await playbookPOST(
    token,
    "upload_prepare",
    {
      title: title.trim().slice(0, 200),
      media_type,
      size: ficheiro.length
    }
  );

  // 2. Transferir o ficheiro pelo servidor Vercel.
  await enviarParaPlaybook(
    dados,
    ficheiro,
    media_type
  );

  // 3. Confirmar o ficheiro no Playbook.
  const concluido = await playbookPOST(
    token,
    "upload_complete",
    {
      signed_gcs_id: dados.signed_gcs_id,
      title: title.trim().slice(0, 200),
      media_type,
      size: ficheiro.length,
      collection_token: PASTA_PRODUTOS
    }
  );

  if (!concluido?.token) {
    console.error("Conclusão inválida:", concluido);
    throw new Error("UPLOAD_COMPLETION_INVALIDO");
  }

  return res.status(200).json({
    sucesso: true,
    asset: {
      token: concluido.token,
      media_type: concluido.media_type || media_type
    }
  });
}

async function obterImagemPublica(produtoId) {
  if (
    typeof produtoId !== "string" ||
    !produtoId.trim() ||
    produtoId.length > 150
  ) {
    throw new Error("PRODUTO_INVALIDO");
  }

  iniciarFirebase();

  const documento = await admin.firestore()
    .collection("produtos")
    .doc(produtoId)
    .get();

  if (!documento.exists) {
    throw new Error("PRODUTO_NAO_ENCONTRADO");
  }

  const produto = documento.data();

  if (produto.estado !== "ativo") {
    throw new Error("PRODUTO_INDISPONIVEL");
  }

  if (!produto.imagemToken) {
    throw new Error("IMAGEM_NAO_ENCONTRADA");
  }

  const imagem = await playbookGET(
    obterTokenPlaybook(),
    produto.imagemToken
  );

  return {
    display_url: imagem.display_url || imagem.url || null
  };
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      erro: "Método não permitido."
    });
  }

  try {
    const parametros = obterParametros(req);
    const acao = parametros.get("acao");

    // Consulta pública da imagem do produto.
    if (acao === "get") {
      const corpo = await lerCorpo(req, 64 * 1024);
      const dados = JSON.parse(corpo.toString("utf8") || "{}");

      const imagem = await obterImagemPublica(
        dados.produtoId
      );

      return res.status(200).json({
        sucesso: true,
        imagem
      });
    }

    // Upload completo numa única chamada.
    if (acao === "upload") {
      return await fazerUpload(req, res);
    }

    return res.status(400).json({
      erro: "Operação inválida."
    });

  } catch (erro) {
    console.error("Erro upload KlikPay:", erro);

    if (erro.message === "AUTH_REQUIRED") {
      return res.status(401).json({
        erro: "Inicia sessão para continuar."
      });
    }

    if (erro.message === "FILE_TOO_LARGE") {
      return res.status(413).json({
        erro: "O ficheiro ultrapassa o limite de 4 MB."
      });
    }

    if (erro.message === "PLAYBOOK_CONFIG") {
      return res.status(500).json({
        erro: "Configuração do Playbook em falta."
      });
    }

    if (erro.message === "PLAYBOOK_ERROR") {
      return res.status(502).json({
        erro: "O Playbook recusou a operação."
      });
    }

    if (
      erro.message.startsWith("GCS_") ||
      erro.message.startsWith("UPLOAD_") ||
      erro.message === "STORAGE_NAO_SUPORTADO"
    ) {
      return res.status(502).json({
        erro: "Não foi possível transferir o ficheiro para o Playbook."
      });
    }

    if (erro.message === "PRODUTO_INVALIDO") {
      return res.status(400).json({
        erro: "Identificador do produto inválido."
      });
    }

    if (
      [
        "PRODUTO_NAO_ENCONTRADO",
        "PRODUTO_INDISPONIVEL",
        "IMAGEM_NAO_ENCONTRADA"
      ].includes(erro.message)
    ) {
      return res.status(404).json({
        erro: "Imagem ou produto indisponível."
      });
    }

    return res.status(500).json({
      erro: "Não foi possível processar o ficheiro."
    });
  }
}
