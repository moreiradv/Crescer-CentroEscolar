let progressionData={rules:[],transitions:[],candidates:[]};

async function loadProgressions(silent=false){
  if(!manager())return;
  try{progressionData=await api('/api/progressions');$('#progressionPanel')?.classList.remove('hidden');renderProgressions();renderProgressionRules()}catch(error){if(!silent)toast('Erro nas progressões',error.message)}
}

function transitionDestinationOptions(transition){
  return (transition.destinations||[]).map(klass=>`<option value="${klass.id}" ${Number(klass.id)===Number(transition.suggestedClassId)?'selected':''}>${esc(klass.name)} • ${esc(klass.shift||'Turno não informado')} • ${klass.school_year}</option>`).join('');
}

function renderProgressions(){
  const list=$('#progressionList');if(!list)return;
  const transitions=progressionData.transitions||[];
  list.innerHTML=transitions.length?transitions.map(transition=>{
    const options=transitionDestinationOptions(transition),pending=Number(transition.pendingStudents||0),total=Number(transition.totalStudents||0),done=Number(transition.alreadyProgressed||0);
    const names=(transition.students||[]).map(student=>`<li><span>${esc(student.name)}</span><b>${student.targetClassId?'Já vinculado':'Pronto'}</b></li>`).join('');
    const action=!options?`<div class="progression-warning"><strong>Turma de destino ausente</strong><span>Crie ${esc(transition.targetGrade)} no ano ${transition.targetYear} em Turmas e alunos antes de continuar.</span></div>`:
      pending?`<label>Turma de destino<select data-transition-destination><option value="">Selecione a turma</option>${options}</select></label><button class="primary-btn" data-confirm-transition="${esc(transition.key)}">Transferir turma completa</button>`:
      `<div class="progression-complete"><strong>Progressão concluída</strong><span>Todos os ${total} alunos já possuem vínculo em ${transition.targetYear}.</span></div>`;
    return`<article class="progression-class-card" data-transition-key="${esc(transition.key)}"><div class="progression-route"><span>${esc(transition.sourceClassName)}<small>${transition.sourceYear}</small></span><b>→</b><span>${esc(transition.targetGrade)}<small>${transition.targetYear}</small></span></div><div class="progression-summary"><strong>${total} ${total===1?'aluno':'alunos'} na turma de origem</strong><p><b>${pending}</b> aguardando progressão${done?` • <b>${done}</b> já vinculados`:''}</p><details><summary>Conferir relação completa</summary><ul>${names}</ul></details></div><div class="progression-action">${action}</div></article>`;
  }).join(''):'<p class="empty-state">Nenhuma turma possui progressão pendente. Crie as turmas e configure as séries para preparar o próximo ano letivo.</p>';
}

function renderProgressionRules(){
  const list=$('#progressionRuleList');if(!list)return;
  list.innerHTML=progressionData.rules.map(rule=>`<button type="button" data-edit-progression-rule="${rule.id}"><span><strong>${esc(rule.from_grade)} → ${esc(rule.to_grade)}</strong><small>Progressão anual configurada</small></span><em class="${rule.status==='active'?'status-active':'status-inactive'}">${rule.status==='active'?'Ativa':'Inativa'}</em></button>`).join('')||'<p class="empty-state">Nenhuma regra configurada.</p>';
}

async function confirmClassProgression(key){
  const transition=(progressionData.transitions||[]).find(item=>item.key===key),card=$(`[data-transition-key="${key}"]`),targetClassId=Number($('[data-transition-destination]',card)?.value);
  if(!transition||!targetClassId)return toast('Escolha a turma','Selecione a turma de destino do próximo ano letivo.');
  const pending=Number(transition.pendingStudents||0),total=Number(transition.totalStudents||0);
  if(!confirm(`Transferir a turma completa: ${total} ${total===1?'aluno':'alunos'} de ${transition.sourceClassName} — ${transition.sourceYear} para ${transition.targetGrade} — ${transition.targetYear}? A operação será única e o histórico anterior será preservado.`))return;
  const button=$('[data-confirm-transition]',card);button.disabled=true;button.textContent='Transferindo e verificando...';
  try{
    const result=await api('/api/progressions/batch',{method:'POST',body:JSON.stringify({sourceClassId:transition.sourceClassId,targetClassId,sourceYear:transition.sourceYear,targetYear:transition.targetYear,expectedStudentIds:(transition.students||[]).map(student=>student.id)})});
    await Promise.allSettled([loadProgressions(true),loadClasses(),loadStudents('',false,String(transition.targetYear)),typeof loadEnrollments==='function'?loadEnrollments(true):Promise.resolve(),typeof loadIndicators==='function'?loadIndicators():Promise.resolve()]);
    toast('Turma transferida com segurança',`${result.totalStudents} alunos confirmados em ${transition.targetYear}; ${result.progressedStudents} novos vínculos e ${result.alreadyLinkedStudents} já existentes. Nenhum histórico de ${transition.sourceYear} foi apagado.`);
  }catch(error){toast('Progressão não concluída',`${error.message} Nenhuma confirmação parcial foi registrada.`)}finally{button.disabled=false;button.textContent=pending?'Transferir turma completa':'Progressão concluída'}
}

function clearProgressionRuleForm(){$('#progressionRuleForm').reset();$('#progressionRuleId').value='';$('#progressionRuleStatus').value='active';$('#progressionRuleError').classList.add('hidden')}
function editProgressionRule(id){const rule=progressionData.rules.find(item=>Number(item.id)===Number(id));if(!rule)return;$('#progressionRuleId').value=rule.id;$('#progressionFromGrade').value=rule.from_grade;$('#progressionToGrade').value=rule.to_grade;$('#progressionRuleStatus').value=rule.status}

$('#progressionList').onclick=event=>{const button=event.target.closest('[data-confirm-transition]');if(button)confirmClassProgression(button.dataset.confirmTransition)};
$('#openProgressionRules').onclick=async()=>{await loadProgressions();$('#progressionRulesModal').showModal()};
$('#closeProgressionRules').onclick=()=>$('#progressionRulesModal').close();
$('#clearProgressionRule').onclick=clearProgressionRuleForm;
$('#progressionRuleList').onclick=event=>{const button=event.target.closest('[data-edit-progression-rule]');if(button)editProgressionRule(button.dataset.editProgressionRule)};
$('#progressionRuleForm').onsubmit=async event=>{event.preventDefault();const id=$('#progressionRuleId').value,box=$('#progressionRuleError');box.classList.add('hidden');try{await api(id?`/api/progression-rules/${id}`:'/api/progression-rules',{method:id?'PUT':'POST',body:JSON.stringify({fromGrade:$('#progressionFromGrade').value,toGrade:$('#progressionToGrade').value,status:$('#progressionRuleStatus').value})});clearProgressionRuleForm();await loadProgressions();toast('Regra salva','As próximas progressões usarão esta correspondência.')}catch(error){box.textContent=error.message;box.classList.remove('hidden')}};

const showPageBeforeProgressions=showPage;
showPage=name=>{const result=showPageBeforeProgressions(name);if(name==='progressao'&&manager())loadProgressions(true);return result};
