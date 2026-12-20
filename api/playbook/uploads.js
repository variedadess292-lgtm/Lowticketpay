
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

function obterParametros(req) {
  const url = new URL(
    req.url,
    `https://${req.headers.host || "localhost"}`
  );

  return url.searchParams;
}

function validarFicheiro(tipo, tamanho) {
  if (
    typeof tipo !== "string" ||
    !Number.isInteger(tamanho) ||
    tamanho <= 0
  ) return false;

  if (tipo.startsWith("image/")) {
    return tamanho <= LIMITE_IMAGEM;
  }

  if (tipo === "application/pdf") {
    return tamanho <= LIMITE_PDF;
  }

  return false;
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
    console.error(
      `Playbook ${endpoint}:`,
      resposta.status,
      resultado
    );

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
    console.error("Playbook GET:", resposta.status, resultado);
    throw new Error("PLAYBOOK_ERROR");
  }

  return resultado.data;
}

// TRANSFERÊNCIA PARA O PLAYBOOK

async function enviarParaPlaybook(dados, ficheiro, tipo) {
  if (!dados?.upload_url || !dados?.signed_gcs_id) {
    console.error("Resposta upload_prepare:", dados);
    throw new Error("UPLOAD_PREPARE_INVALIDO");
  }

  if (
    dados.storage_provider &&
    dados.storage_provider !== "gcs"
  ) {
    throw new Error("STORAGE_NAO_SUPORTADO");
  }

  const headersInicio = {
    "x-goog-resumable": "start",
    "Content-Type": tipo
  };

  const extensao =
    dados.file_extension ||
    dados.extension;

  if (extensao) {
    headersInicio["x-goog-meta-extension"] = extensao;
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
      "Erro ao iniciar transferência GCS:",
      inicio.status,
      await inicio.text()
    );

    throw new Error("GCS_INICIO_FALHOU");
  }

  const enderecoSessao = inicio.headers.get("location");

  if (!enderecoSessao) {
    throw new Error("GCS_SESSAO_NAO_ENCONTRADA");
  }

  const envio = await fetch(enderecoSessao, {
    method: "PUT",
    headers: {
      "Content-Type": tipo
    },
    body: ficheiro
  });

  if (!envio.ok) {
    console.error(
      "Erro ao transferir ficheiro:",
      envio.status,
      await envio.text()
    );

    throw new Error("GCS_ENVIO_FALHOU");
  }
}

// UPLOAD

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
      erro: "O ficheiro ultrapassa o limite de 4 MB."
    });
  }

  const token = obterTokenPlaybook();

  const titulo = title.trim().slice(0, 200);

  const dados = await playbookPOST(
    token,
    "upload_prepare",
    {
      title: titulo,
      media_type,
      size: ficheiro.length
    }
  );

  await enviarParaPlaybook(
    dados,
    ficheiro,
    media_type
  );

  const concluido = await playbookPOST(
    token,
    "upload_complete",
    {
      signed_gcs_id: dados.signed_gcs_id,
      title: titulo,
      media_type,
      size: ficheiro.length,
      collection_token: PASTA_PRODUTOS
    }
  );

  if (!concluido?.token) {
    console.error("Resposta upload_complete:", concluido);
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

// OBTER IMAGEM PÚBLICA DO PRODUTO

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

// HANDLER PRINCIPAL

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      erro: "Método não permitido."
    });
  }

  try {
    const parametros = obterParametros(req);
    const acao = parametros.get("acao");

    if (acao === "get") {
      const corpo = await lerCorpo(req, 64 * 1024);
      const dados = JSON.parse(
        corpo.toString("utf8") || "{}"
      );

      const imagem = await obterImagemPublica(
        dados.produtoId
      );

      return res.status(200).json({
        sucesso: true,
        imagem
      });
    }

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
        erro: "O Playbook recusou a operação. Consulta os registos da função."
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
