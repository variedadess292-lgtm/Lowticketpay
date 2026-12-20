
import admin from "firebase-admin";

function iniciarFirebase() {
  if (admin.apps.length) return admin.app();

  const credenciais = JSON.parse(
    process.env.FIREBASE_SERVICE_ACCOUNT
  );

  return admin.initializeApp({
    credential: admin.credential.cert(credenciais)
  });
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      erro: "Método não permitido."
    });
  }

  try {
    const segredo = process.env.ADMIN_SETUP_SECRET;

    if (!segredo || req.body?.segredo !== segredo) {
      return res.status(403).json({
        erro: "Autorização inválida."
      });
    }

    iniciarFirebase();

    const email = "elvesmutombene97@gmail.com";

    const utilizador = await admin.auth().getUserByEmail(email);

    const claimsAtuais = utilizador.customClaims || {};

    await admin.auth().setCustomUserClaims(
      utilizador.uid,
      {
        ...claimsAtuais,
        admin: true
      }
    );

    return res.status(200).json({
      sucesso: true,
      mensagem: "Administrador configurado com sucesso."
    });

  } catch (erro) {
    console.error("Erro ao configurar administrador:", erro);

    return res.status(500).json({
      erro: "Não foi possível configurar o administrador."
    });
  }
}

