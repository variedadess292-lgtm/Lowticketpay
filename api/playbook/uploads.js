
import admin from "firebase-admin";

const PLAYBOOK_API = "https://api.playbook.com/v1";
const ORGANIZACAO = "klikpay";
const PASTA_PRODUTOS = "Hu3CLTvmHHUM6cqZXA5axsLa";

function iniciarFirebase() {
  if (admin.apps.length) {
    return admin.app();
  }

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

  const resultado = await resposta.json();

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

  const resultado = await resposta.json();

  if (!resposta.ok) {
    console.error("Erro Playbook:", resultado);
    throw new Error("PLAYBOOK_ERROR");
  }

  return resultado.data;
}

function ficheiroPermitido(media_type) {
  return (
    typeof media_type === "string" &&
    (
      media_type.startsWith("image/") ||
      media_type === "application/pdf"
    )
  );
}

function tamanhoValido(size) {
  return (
    Number.isSafeInteger(size) &&
    size > 0
  );
}

// Consulta pública das imagens de produtos ativos.
async function obterImagemPublica(produtoId) {
  iniciarFirebase();

  if (
    typeof produtoId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,150}$/.test(produtoId)
  ) {
    throw new Error("PRODUTO_INVALIDO");
  }

  const documento = await admin
    .firestore()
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

  if (
    typeof produto.imagemToken !== "string" ||
    !produto.imagemToken.trim()
  ) {
    throw new Error("IMAGEM_NAO_ENCONTRADA");
  }

  const token = process.env.PLAYBOOK_API_TOKEN;

  if (!token) {
    throw new Error("PLAYBOOK_CONFIG_ERROR");
  }

  const imagem = await playbookGET(
    token,
    produto.imagemToken
  );

  if (!imagem?.display_url) {
    throw new Error("IMAGEM_INDISPONIVEL");
  }

  return {
    token: imagem.token,
    display_url: imagem.display_url,
    media_type: imagem.media_type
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

    if (acao === "get") {
      const imagem = await obterImagemPublica(
        req.body?.produtoId
      );

      return res.status(200).json({
        sucesso: true,
        imagem
      });
    }

    await autenticar(req);

    const token = process.env.PLAYBOOK_API_TOKEN;

    if (!token) {
      return res.status(500).json({
        erro: "Configuração do Playbook em falta."
      });
    }

    // PREPARAR ENVIO
    if (acao === "prepare") {
      const {
        title,
        media_type,
        size
      } = req.body || {};

      if (
        typeof title !== "string" ||
        !title.trim() ||
        !ficheiroPermitido(media_type) ||
        !tamanhoValido(size)
      ) {
        return res.status(400).json({
          erro: "Ficheiro inválido. Envia uma imagem ou um PDF válido."
        });
      }

      const dados = await playbookPOST(
        token,
        "upload_prepare",
        {
          title: title.slice(0, 200),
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

      if (
        typeof signed_gcs_id !== "string" ||
        !signed_gcs_id ||
        typeof title !== "string" ||
        !ficheiroPermitido(media_type) ||
        !tamanhoValido(size)
      ) {
        return res.status(400).json({
          erro: "Dados de conclusão inválidos."
        });
      }

      const dados = await playbookPOST(
        token,
        "upload_complete",
        {
          signed_gcs_id,
          ...(multipart_upload_id
            ? { multipart_upload_id }
            : {}),
          title: title.slice(0, 200),
          media_type,
          size,
          collection_token: PASTA_PRODUTOS
        }
      );

      const asset = {
        token: dados.token,
        media_type: dados.media_type,
        display_url: dados.display_url || null
      };

      return res.status(200).json({
        sucesso: true,
        asset,

        // Compatibilidade com o código antigo das imagens.
        imagem: asset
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
      erro.message === "PRODUTO_NAO_ENCONTRADO" ||
      erro.message === "PRODUTO_INDISPONIVEL" ||
      erro.message === "IMAGEM_NAO_ENCONTRADA"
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
