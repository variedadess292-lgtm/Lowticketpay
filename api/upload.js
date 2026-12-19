import admin from "firebase-admin";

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

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      erro: "Método não permitido."
    });
  }

  try {
    const autorizacao = req.headers.authorization;

    if (!autorizacao || !autorizacao.startsWith("Bearer ")) {
      return res.status(401).json({
        erro: "Autenticação necessária."
      });
    }

    const token = autorizacao.split("Bearer ")[1];

    iniciarFirebase();

    const utilizador = await admin.auth().verifyIdToken(token);

    return res.status(200).json({
      sucesso: true,
      vendedorId: utilizador.uid
    });

  } catch (erro) {
    console.error("Erro de autenticação:", erro.message);

    return res.status(401).json({
      erro: "Não foi possível validar a autenticação."
    });
  }
}
