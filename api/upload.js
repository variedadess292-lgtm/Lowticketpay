
import admin from "firebase-admin";

const PLAYBOOK_API = "https://api.playbook.com/v1";
const ORGANIZACAO = "klikpay";
const PASTA_PRODUTOS = "Hu3CLTvmHHUM6cqZXA5axsLa";
const LIMITE_IMAGEM = 4 * 1024 * 1024;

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
      body: JSON.stringify({ asset: dados })
    }
  );

  const resultado = await resposta.json();

  if (!resposta.ok) {
    console.error("Playbook:", resultado);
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
    console.error("Playbook:", resultado);
    throw new Error("PLAYBOOK_ERROR");
  }

  return resultado.data;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      erro: "Método não permitido."
    });
  }

  try {
    await autenticar(req);

    const token = process.env.PLAYBOOK_API_TOKEN;

    if (!token) {
      return res.status(500).json({
        erro: "Configuração do Playbook em falta."
      });
    }

    const { acao } = req.body || {};

    if (acao === "prepare") {
      const { title, media_type, size } = req.body;

      if (
        typeof title !== "string" ||
        !title.trim() ||
        typeof media_type !== "string" ||
        !media_type.startsWith("image/") ||
        !Number.isInteger(size) ||
        size <= 0 ||
        size > LIMITE_IMAGEM
      ) {
        return res.status(400).json({
          erro: "Imagem inválida. O limite é 4 MB."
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

    if (acao === "complete") {
      const {
        signed_gcs_id,
        multipart_upload_id,
        title,
        media_type,
        size
      } = req.body;

      if (
        !signed_gcs_id ||
        typeof title !== "string" ||
        !media_type ||
        !Number.isInteger(size) ||
        size <= 0 ||
        size > LIMITE_IMAGEM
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
          title,
          media_type,
          size,
          collection_token: PASTA_PRODUTOS
        }
      );

      return res.status(200).json({
        sucesso: true,
        imagem: {
          token: dados.token,
          media_type: dados.media_type
        }
      });
    }

    if (acao === "get") {
      const { imagemToken } = req.body;

      if (
        typeof imagemToken !== "string" ||
        !imagemToken.trim()
      ) {
        return res.status(400).json({
          erro: "Identificador da imagem inválido."
        });
      }

      const dados = await playbookGET(
        token,
        imagemToken
      );

      return res.status(200).json({
        sucesso: true,
        imagem: {
          token: dados.token,
          display_url: dados.display_url,
          media_type: dados.media_type
        }
      });
    }

    return res.status(400).json({
      erro: "Operação inválida."
    });

  } catch (erro) {
    if (erro.message === "AUTH_REQUIRED") {
      return res.status(401).json({
        erro: "Inicia sessão para continuar."
      });
    }

    console.error("Erro Playbook:", erro);

    return res.status(500).json({
      erro: "Não foi possível processar a imagem."
    });
  }
}
