
import admin from "firebase-admin";
import { Storage } from "megajs";
import { randomUUID } from "node:crypto";

const LIMITE_IMAGEM = 4 * 1024 * 1024;
const LIMITE_PDF = 4 * 1024 * 1024;

export const config = {
  api: {
    bodyParser: false
  }
};

let megaPromise = null;

// INICIAR FIREBASE
function iniciarFirebase() {
  if (admin.apps.length) return admin.app();

  const credenciais = JSON.parse(
    process.env.FIREBASE_SERVICE_ACCOUNT
  );

  return admin.initializeApp({
    credential: admin.credential.cert(credenciais)
  });
}

// AUTENTICAR UTILIZADOR
async function autenticar(req) {
  const autorizacao = req.headers.authorization || "";

  if (!autorizacao.startsWith("Bearer ")) {
    throw new Error("AUTH_REQUIRED");
  }

  iniciarFirebase();

  return admin.auth().verifyIdToken(
    autorizacao.substring(7)
  );
}

// LIGAR AO MEGA
async function obterMega() {
  if (!process.env.MEGA_EMAIL || !process.env.MEGA_PASSWORD) {
    throw new Error("MEGA_CONFIG");
  }

  if (!megaPromise) {
    megaPromise = new Storage({
      email: process.env.MEGA_EMAIL,
      password: process.env.MEGA_PASSWORD,
      keepalive: false
    }).ready;
  }

  return megaPromise;
}

// OBTER OU CRIAR PASTA
async function obterPasta(pai, nome) {
  const existente = pai.children.find(
    item => item.directory && item.name === nome
  );

  if (existente) return existente;

  return await pai.mkdir(nome);
}

// LER PARÂMETROS
function obterParametros(req) {
  const url = new URL(
    req.url,
    `https://${req.headers.host || "localhost"}`
  );

  return url.searchParams;
}

// LER FICHEIRO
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

// FAZER UPLOAD PARA O MEGA
async function fazerUpload(req, res) {
  const utilizador = await autenticar(req);
  const parametros = obterParametros(req);

  const tipo = parametros.get("tipo");
  const nomeOriginal = parametros.get("nome");

  if (!["imagem", "pdf"].includes(tipo) || !nomeOriginal) {
    return res.status(400).json({
      sucesso: false,
      erro: "Dados do ficheiro inválidos."
    });
  }

  const mime = req.headers["content-type"] || "";

  const imagensPermitidas = [
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif"
  ];

  if (
    (tipo === "imagem" && !imagensPermitidas.includes(mime)) ||
    (tipo === "pdf" && mime !== "application/pdf")
  ) {
    return res.status(400).json({
      sucesso: false,
      erro: "Formato não permitido."
    });
  }

  const limite = tipo === "imagem"
    ? LIMITE_IMAGEM
    : LIMITE_PDF;

  const ficheiro = await lerCorpo(req, limite);

  if (!ficheiro.length) {
    return res.status(400).json({
      sucesso: false,
      erro: "O ficheiro está vazio."
    });
  }

  const mega = await obterMega();

  const pastaPrincipal = await obterPasta(
    mega.root,
    "klikpay"
  );

  const pastaDestino = await obterPasta(
    pastaPrincipal,
    tipo === "imagem" ? "IMAGENS" : "FICHEIROS"
  );

  const nomeLimpo = nomeOriginal
    .replace(/[^\p{L}\p{N}._-]/gu, "_")
    .slice(0, 120);

  const nomeFinal = `${Date.now()}_${randomUUID()}_${nomeLimpo}`;

  const arquivo = await pastaDestino
    .upload(nomeFinal, ficheiro)
    .complete;

  let imagemUrl = null;

  if (tipo === "imagem") {
    imagemUrl = await arquivo.link();
  }

  return res.status(200).json({
    sucesso: true,
    ficheiro: {
      nome: nomeFinal,
      tipo,
      media_type: mime,
      imagemUrl,
      megaNodeId: arquivo.nodeId || null,
      vendedorId: utilizador.uid
    }
  });
}

// API PRINCIPAL
export default async function handler(req, res) {
  const origem = req.headers.origin || "";

  const origemPermitida =
    process.env.KLIKPAY_ORIGIN ||
    "https://klikpay.vercel.app";

  res.setHeader("Vary", "Origin");

  if (origem === origemPermitida) {
    res.setHeader("Access-Control-Allow-Origin", origem);
  }

  res.setHeader(
    "Access-Control-Allow-Methods",
    "POST, OPTIONS"
  );

  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type"
  );

  res.setHeader("Access-Control-Max-Age", "86400");

  // PERMITIR PRÉ-REQUISIÇÃO DO NAVEGADOR
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({
      sucesso: false,
      erro: "Método não permitido."
    });
  }

  try {
    const parametros = obterParametros(req);

    if (parametros.get("acao") === "upload") {
      return await fazerUpload(req, res);
    }

    return res.status(400).json({
      sucesso: false,
      erro: "Operação inválida."
    });

  } catch (erro) {
    console.error("Erro na API MEGA KlikPay:", erro);

    if (erro.message === "AUTH_REQUIRED") {
      return res.status(401).json({
        sucesso: false,
        erro: "Inicia sessão para continuar."
      });
    }

    if (erro.message === "MEGA_CONFIG") {
      return res.status(500).json({
        sucesso: false,
        erro: "Configuração do MEGA em falta na Vercel."
      });
    }

    if (erro.message === "FILE_TOO_LARGE") {
      return res.status(413).json({
        sucesso: false,
        erro: "O ficheiro ultrapassa 4 MB."
      });
    }

    return res.status(500).json({
      sucesso: false,
      erro: "Não foi possível processar o ficheiro."
    });
  }
}
