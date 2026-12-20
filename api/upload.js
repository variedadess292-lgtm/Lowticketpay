
import admin from "firebase-admin";

const PLAYBOOK_API = "https://api.playbook.com/v1";
const ORGANIZACAO = "klikpay";
const PASTA_PRODUTOS = "Hu3CLTvmHHUM6cqZXA5axsLa";
const LIMITE_IMAGEM = 15 * 1024 * 1024;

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

async function chamarPlaybook(token, endpoint, dados) {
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

    throw new Error(
      resultado.errors?.[0]?.message ||
      resultado.error ||
      "Falha na comunicação com Playbook."
    );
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
    const autorizacao = req.headers.authorization;

    if (!autorizacao?.startsWith("Bearer ")) {
      return res.status(401).json({
        erro: "Autenticação necessária."
      });
    }

    iniciarFirebase();

    const utilizador = await admin.auth().verifyIdToken(
      autorizacao.split("Bearer ")[1]
    );

    const playbookToken = process.env.PLAYBOOK_API_TOKEN;

    if (!playbookToken) {
      return res.status(500).json({
        erro: "Token Playbook não configurado."
      });
    }

    const { acao } = req.body || {};

    // PREPARAR ENVIO
    if (acao === "prepare") {
      const { title, media_type, size } = req.body;

      if (
        !title ||
        typeof title !== "string" ||
        !media_type ||
        !media_type.startsWith("image/") ||
        !Number.isInteger(size) ||
        size <= 0 ||
        size > LIMITE_IMAGEM
      ) {
        return res.status(400).json({
          erro: "Imagem inválida ou superior a 15 MB."
        });
      }

      const dados = await chamarPlaybook(
        playbookToken,
        "upload_prepare",
        {
          title: title.slice(0, 200),
          media_type,
          size
        }
      );

      return res.status(200).json({
        sucesso: true,
        vendedorId: utilizador.uid,
        upload: dados
      });
    }

    // CONFIRMAR ENVIO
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
        !title ||
        !media_type ||
        !Number.isInteger(size) ||
        size <= 0 ||
        size > LIMITE_IMAGEM
      ) {
        return res.status(400).json({
          erro: "Dados de conclusão inválidos."
        });
      }

      const dados = await chamarPlaybook(
        playbookToken,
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
        vendedorId: utilizador.uid,
        imagem: {
          token: dados.token,
          media_type: dados.media_type,
          display_url: dados.display_url
        }
      });
    }

    return res.status(400).json({
      erro: "Operação inválida."
    });

  } catch (erro) {
    console.error("Erro no upload:", erro.message);

    return res.status(500).json({
      erro: "Não foi possível processar o upload."
    });
  }
}
