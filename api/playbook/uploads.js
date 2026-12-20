
import admin from "firebase-admin";

const PLAYBOOK_API = "https://api.playbook.com/v1";
const ORGANIZACAO = "klikpay";
const PASTA_PRODUTOS = "Hu3CLTvmHHUM6cqZXA5axsLa";

const LIMITE_IMAGEM = 4 * 1024 * 1024;
const LIMITE_PDF = 20 * 1024 * 1024;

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

function validarFicheiro(media_type, size) {
  if (
    typeof media_type !== "string" ||
    !Number.isInteger(size) ||
    size <= 0
  ) {
    return false;
  }

  if (media_type.startsWith("image/")) {
    return size <= LIMITE_IMAGEM;
  }

  if (media_type === "application/pdf") {
    return size <= LIMITE_PDF;
  }

  return false;
}

function mensagemLimite(media_type) {
  if (media_type === "application/pdf") {
    return "O PDF não pode ultrapassar 20 MB.";
  }

  if (media_type?.startsWith("image/")) {
    return "A imagem não pode ultrapassar 4 MB.";
  }

  return "Formato não permitido. Envia uma imagem ou PDF.";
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

async function obterImagemPublica(produtoId) {
  if (
    typeof produtoId !== "string" ||
    !produtoId.trim() ||
    produtoId.length > 150
  ) {
    throw new Error("PRODUTO_INVALIDO");
  }

  iniciarFirebase();

  const db = admin.firestore();

  const documento = await db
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

  const token = process.env.PLAYBOOK_API_TOKEN;

  if (!token) {
    throw new Error("PLAYBOOK_CONFIG");
  }

  const imagem = await playbookGET(
    token,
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
    const { acao } = req.body || {};

    // Consulta pública de imagem
    if (acao === "get") {
      const imagem = await obterImagemPublica(
        req.body?.produtoId
      );

      return res.status(200).json({
        sucesso: true,
        imagem
      });
    }

    // Autenticação para envio
    await autenticar(req);

    const token = process.env.PLAYBOOK_API_TOKEN;

    if (!token) {
      return res.status(500).json({
        erro: "Configuração do Playbook em falta."
      });
    }

    // PREPARAR ENVIO
    if (acao === "prepare") {
      const { title, media_type, size } = req.body || {};

      if (!validarFicheiro(media_type, size)) {
        return res.status(400).json({
          erro: mensagemLimite(media_type)
        });
      }

      if (
        typeof title !== "string" ||
        !title.trim()
      ) {
        return res.status(400).json({
          erro: "Nome do ficheiro inválido."
        });
      }

      const dados = await playbookPOST(
        token,
        "upload_prepare",
        {
          title: title.trim().slice(0, 200),
          media_type,
          size
        }
      );

      return res.status(200).json({
        sucesso: true,
        upload: dados
      });
    }

    // CONCLUIR ENVIO
    if (acao === "complete") {
      const {
        signed_gcs_id,
        multipart_upload_id,
        title,
        media_type,
        size
      } = req.body || {};

      if (!validarFicheiro(media_type, size)) {
        return res.status(400).json({
          erro: mensagemLimite(media_type)
        });
      }

      if (
        (!signed_gcs_id && !multipart_upload_id) ||
        typeof title !== "string" ||
        !title.trim()
      ) {
        return res.status(400).json({
          erro: "Dados de conclusão inválidos."
        });
      }

      const dadosConclusao = {
        ...(signed_gcs_id ? { signed_gcs_id } : {}),
        ...(multipart_upload_id
          ? { multipart_upload_id }
          : {}),
        title: title.trim().slice(0, 200),
        media_type,
        size,
        collection_token: PASTA_PRODUTOS
      };

      const dados = await playbookPOST(
        token,
        "upload_complete",
        dadosConclusao
      );

      if (!dados?.token) {
        console.error("Resposta de conclusão inválida:", dados);

        return res.status(502).json({
          erro: "O Playbook não confirmou o registo do ficheiro."
        });
      }

      const ficheiro = {
        token: dados.token,
        media_type: dados.media_type || media_type
      };

      return res.status(200).json({
        sucesso: true,
        asset: ficheiro,
        imagem: ficheiro
      });
    }

    return res.status(400).json({
      erro: "Operação inválida."
    });

  } catch (erro) {
    console.error("Erro Playbook:", erro);

    if (erro.message === "AUTH_REQUIRED") {
      return res.status(401).json({
        erro: "Inicia sessão para continuar."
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

    if (erro.message === "PLAYBOOK_ERROR") {
      return res.status(502).json({
        erro: "O Playbook recusou a operação. Verifica a configuração e os dados do envio."
      });
    }

    return res.status(500).json({
      erro: "Não foi possível processar o ficheiro."
    });
  }
}
