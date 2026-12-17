// Perguntas ao usuário com o visual do app, no lugar do confirm() e do prompt() do navegador.

function abrir(texto, sim, campo) {
  const dlg = document.createElement('dialog');
  dlg.className = 'aviso';
  const form = document.createElement('form');
  form.method = 'dialog';
  const p = document.createElement('p');
  p.textContent = texto;
  form.append(p);
  if (campo) {
    campo.setAttribute('aria-label', texto);
    form.append(campo);
  }
  const linha = document.createElement('div');
  linha.className = 'row';
  const botao = (rotulo, classe, valor) => Object.assign(document.createElement('button'), { textContent: rotulo, className: classe, value: valor, type: 'button', onclick: () => dlg.close(valor) });
  const nao = botao('Cancelar', 'nao', '');
  const ok = botao(sim, 'primary sim', 'sim');
  linha.append(nao, ok);
  form.append(linha);
  form.onsubmit = e => { e.preventDefault(); dlg.close('sim'); };
  dlg.append(form);
  // Tocar fora cancela.
  dlg.addEventListener('click', e => {
    const r = dlg.getBoundingClientRect();
    if (e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dlg.close('');
  });
  document.body.append(dlg);
  dlg.returnValue = '';
  dlg.showModal();
  if (campo) campo.select();
  else nao.focus();
  return new Promise(fim => dlg.addEventListener('close', () => {
    dlg.remove();
    fim(dlg.returnValue === 'sim');
  }));
}

export const confirmar = (texto, sim = 'Continuar') => abrir(texto, sim);

// Devolve o texto digitado, ou null se a pessoa cancelou.
export async function perguntar(texto, valor = '', sim = 'Salvar') {
  const campo = Object.assign(document.createElement('input'), { value: valor });
  return await abrir(texto, sim, campo) ? campo.value : null;
}
