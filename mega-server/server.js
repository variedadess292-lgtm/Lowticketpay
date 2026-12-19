
import express from "express";
import cors from "cors";
import multer from "multer";
import admin from "firebase-admin";
import { Storage } from "megajs";

const app = express();

const PORT = process.env.PORT || 10000;
const LIMITE = 15 * 1024 * 1024;

app.use(cors({
  origin: process.env.KLIKPAY_ORIGIN || "https://klikpay.vercel.app"
}));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: LIMITE
  }
});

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

let megaPromise;

async function iniciarMega() {
  if (!megaPromise) {
    megaPromise = new Storage({
      email: process.env.MEGA_EMAIL,
      password: process.env.MEGA_PASSWORD,
      keepalive: false
    }).ready.catch((erro) => {
      megaPromise = null;
      throw erro;
    });
  }

  return megaPromise;
}

app.get("/", (req, res) => {
  res.json({
    servico: "KlikPay MEGA",
    estado: "ativo"
  });
});

app.post("/upload", upload.single("file"), async (req, res) => {
  try {
    const autorizacao = req.headers.authorization;

    if (!autorizacao?.startsWith("Bearer ")) {
      return res.status(401).json({
        erro: "Autenticação necessária."
      });
    }

    iniciarFirebase();

    const token = autorizacao.substring(7);

    const utilizador = await admin.auth().verifyIdToken(token);

    if (!req.file) {
      return res.status(400).json({
        erro: "Nenhum ficheiro recebido."
      });
    }

    const tipo = req.body.tipo;

    if (!["imagem", "ficheiro"].includes(tipo)) {
      return res.status(400).json({
        erro: "Tipo de ficheiro inválido."
      });
    }

    if (
      tipo === "imagem" &&
      !req.file.mimetype.startsWith("image/")
    ) {
      return res.status(400).json({
        erro: "Apenas imagens são permitidas nesta categoria."
      });
    }

    const storage = await iniciarMega();

    const pasta = storage.navigate(
      tipo === "imagem"
        ? "KLIKPAY/IMAGENS"
        : "KLIKPAY/FICHEIROS"
    );

    if (!pasta || !pasta.directory) {
      return res.status(500).json({
        erro: "Pasta de armazenamento não encontrada no MEGA."
      });
    }

    const nomeSeguro = req.file.originalname
      .replace(/[^a-zA-Z0-9._-]/g, "_")
      .slice(-120);

    const nomeFinal =
      `${utilizador.uid}_${Date.now()}_${nomeSeguro}`;

    const ficheiroEnviado = await pasta.upload({
      name: nomeFinal,
      size: req.file.size
    }, req.file.buffer).complete;

    return res.status(200).json({
      sucesso: true,
      nome: ficheiroEnviado.name,
      vendedorId: utilizador.uid,
      tipo
    });

  } catch (erro) {
    console.error("Erro no upload:", erro.message);

    return res.status(500).json({
      erro: "Não foi possível enviar o ficheiro."
    });
  }
});

app.use((erro, req, res, next) => {
  if (erro instanceof multer.MulterError) {
    return res.status(413).json({
      erro: "O ficheiro ultrapassa o limite de 15 MB."
    });
  }

  console.error(erro);

  return res.status(500).json({
    erro: "Erro interno do servidor."
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Servidor KlikPay ativo na porta ${PORT}`);
});
