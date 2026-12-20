
export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({
      erro: "Método não permitido"
    });
  }

  try {
    const token = process.env.PLAYBOOK_API_TOKEN;

    if (!token) {
      return res.status(500).json({
        erro: "Token Playbook não configurado"
      });
    }

    const resposta = await fetch(
      "https://api.playbook.com/v1/klikpay/boards?depth=all&displayable_assets=false&per_page=100",
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json"
        }
      }
    );

    const dados = await resposta.json();

    return res.status(resposta.status).json(dados);

  } catch (erro) {
    return res.status(500).json({
      erro: "Falha ao consultar pastas do Playbook"
    });
  }
}
