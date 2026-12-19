
import express from "express";
import cors from "cors";
import multer from "multer";
import admin from "firebase-admin";
import { Storage } from "megajs";

const app = express();

const PORT = process.env.PORT || 10000;
const LIMITE = 15 * 1024 * 1024;

const ORIGEM_PERMITIDA = (
  process.env.KLIKPAY_ORIGIN || "https://klikpay.vercel.app"
).replace(/\/+$/, "");

// REGISTO DOS PEDIDOS E RESPOSTAS
app.use((req, res, next) => {
  console.log(
    `[PEDIDO] ${req.method} ${req.path} | Origem: ${req.headers.origin || "Não indicada"}`
  );

  res.on("finish", () => {
    console.log(
      `[RESPOSTA] ${req.method} ${req.path} | Estado: ${res.statusCode}`
    );
  });

  next();
});

// CONFIGURAÇÃO CORS
const corsOptions = {
  origin: (origin, callback) => {
    if (!origin || origin === ORIGEM_PERMITIDA) {
      return callback(null, true);
    }

    console.log("Origem bloqueada pelo CORS:", origin);
    return callback(new Error("Origem não autorizada."));
  },
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  optionsSuccessStatus: 204,
  preflightContinue: true,
  maxAge: 86400
};

app.use(cors(corsOptions));

// RESPOSTA EXPLÍCITA AO PREFLIGHT
app.options("/upload", (req, res) => {
  return res.sendStatus(204);
});

// FIREBASE
function iniciarFirebase() {
  if (admin.apps.length) {
    return admin.app();
  }

  if (!process.env.FIREBASE_SERVICE_ACCOUNT) {
    throw new Error("Credenciais Firebase não configuradas.");
  }

  const credenciais = JSON.parse(
    process.env.FIREBASE_SERVICE_ACCOUNT
  );

  return admin.initializeApp({
    credential: admin.credential.cert(credenciais)
  });
}

// MEGA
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

// UPLOAD
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: LIMITE
  }
});

// AUTENTICAÇÃO FIREBASE
async function verificarAutenticacao(req, res, next) {
  try {
    const autorizacao = req.headers.authorization;

    if (!autorizacao?.startsWith("Bearer ")) {
      return res.status(401).json({
        sucesso: false,
        erro: "Autenticação necessária."
      });
    }

    iniciarFirebase();

    const token = autorizacao.substring(7);

    req.utilizador = await admin
      .auth()
      .verifyIdToken(token);

    next();

  } catch (erro) {
    console.error("Erro de autenticação:", erro.message);

    return res.status(401).json({
      sucesso: false,
      erro: "Sessão inválida. Inicie sessão novamente."
    });
  }
}

// PÁGINA INICIAL
app.get("/", (req, res) => {
  res.json({
    servico: "KlikPay MEGA",
    estado: "ativo"
  });
});

// ENVIO DE IMAGENS E FICHEIROS
app.post(
  "/upload",
  verificarAutenticacao,
  upload.single("file"),
  async (req, res) => {
    try {
      console.log("Upload recebido:", req.body.tipo);

      if (!req.file) {
        return res.status(400).json({
          sucesso: false,
          erro: "Nenhum ficheiro recebido."
        });
      }

      const tipo = req.body.tipo;

      if (!["imagem", "ficheiro"].includes(tipo)) {
        return res.status(400).json({
          sucesso: false,
          erro: "Tipo de ficheiro inválido."
        });
      }

      if (
        tipo === "imagem" &&
        !req.file.mimetype.startsWith("image/")
      ) {
        return res.status(400).json({
          sucesso: false,
          erro: "Selecione uma imagem válida."
        });
      }

      console.log("A ligar ao MEGA...");

      const storage = await iniciarMega();

      const caminho = tipo === "imagem"
        ? "KLIKPAY/IMAGENS"
        : "KLIKPAY/FICHEIROS";

      const pasta = storage.navigate(caminho);

      if (!pasta || !pasta.directory) {
        throw new Error(
          "Pasta de armazenamento não encontrada no MEGA."
        );
      }

      const nomeSeguro = req.file.originalname
        .replace(/[^a-zA-Z0-9._-]/g, "_")
        .slice(-120);

      const nomeFinal =
        `${req.utilizador.uid}_${Date.now()}_${nomeSeguro}`;

      console.log("A enviar ficheiro para o MEGA:", nomeFinal);

      const ficheiroEnviado = await pasta.upload({
        name: nomeFinal,
        size: req.file.size
      }, req.file.buffer).complete;

      let imagemURL = null;

      if (tipo === "imagem") {
        imagemURL = await ficheiroEnviado.link();
      }

      console.log("Upload concluído:", nomeFinal);

      return res.status(200).json({
        sucesso: true,
        nome: ficheiroEnviado.name,
        imagemURL,
        vendedorId: req.utilizador.uid,
        tipo
      });

    } catch (erro) {
      console.error("ERRO NO UPLOAD:", erro);

      return res.status(500).json({
        sucesso: false,
        erro: erro.message ||
          "Não foi possível enviar o ficheiro para o MEGA."
      });
    }
  }
);

// TRATAMENTO DE ERROS
app.use((erro, req, res, next) => {
  console.error("ERRO DO SERVIDOR:", erro.message);

  if (erro instanceof multer.MulterError) {
    return res.status(413).json({
      sucesso: false,
      erro: "O ficheiro ultrapassa o limite de 15 MB."
    });
  }

  if (erro.message === "Origem não autorizada.") {
    return res.status(403).json({
      sucesso: false,
      erro: "Origem não autorizada."
    });
  }

  return res.status(500).json({
    sucesso: false,
    erro: "Erro interno do servidor."
  });
});

// INICIAR SERVIDOR
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Servidor KlikPay ativo na porta ${PORT}`);
  console.log("Origem permitida:", ORIGEM_PERMITIDA);
});
