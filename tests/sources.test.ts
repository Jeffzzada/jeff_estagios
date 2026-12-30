import assert from 'node:assert/strict';
import test from 'node:test';
import { mapAdzunaJob } from '../src/sources/adzuna.js';
import { mapCieeJob } from '../src/sources/ciee.js';
import { extractJobsFromEmailText } from '../src/sources/email-alerts.js';
import {
  extractEmpregareIdFromUrl,
  mapEmpregareJob,
  normalizeEmpregareStipend,
  parseEmpregareDetailHtml,
} from '../src/sources/empregare.js';
import {
  extractGupySummary,
  isGupyJobActive,
  normalizeGupyText,
  parseGupyDetailHtml,
  parseGupyNextData,
  resolveGupyCompanyName,
} from '../src/sources/gupy.js';
import { mapIelJob } from '../src/sources/iel.js';
import { mapJobicyJob } from '../src/sources/jobicy.js';
import { parseLinkedInSearchCards } from '../src/sources/linkedin.js';
import {
  detectSuperEstagiosModality,
  parseSuperEstagiosCards,
  parseSuperEstagiosDetail,
} from '../src/sources/superestagios.js';

test('parseGupyNextData extracts jobs and pagination from SSR HTML', () => {
  const payload = {
    props: {
      pageProps: {
        initialJobList: {
          pagination: { total: 2, limit: 12, offset: 0 },
          data: [
            {
              id: 98765,
              name: 'Estágio em Ciências Contábeis',
              careerPageName: 'Consultoria SSA',
              city: 'Salvador',
              state: 'Bahia',
              workplaceType: 'hybrid',
              description: '<p>Apoio na área fiscal e contábil.</p>',
              jobUrl: 'https://consultoria.gupy.io/job/98765',
            },
          ],
        },
      },
    },
  };
  const html = `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(payload)}</script></body></html>`;
  const parsed = parseGupyNextData(html);
  assert.equal(parsed.total, 2);
  assert.equal(parsed.jobs.length, 1);
  assert.equal(parsed.jobs[0].name, 'Estágio em Ciências Contábeis');
});

test('mapCieeJob maps public CIEE vitrine payload cleanly', () => {
  const mapped = mapCieeJob({
    codigoVaga: 6322617,
    tipoVaga: 'ESTAGIO',
    nomeEmpresa: "''CAFE VIDA''",
    areaProfissional: 'Administrativa',
    bolsaAuxilio: 774.06,
    beneficios: [{ beneficio: 'Restaurante no local', valor: 0 }],
    descricao: 'Atendimento e planilhas administrativas',
    local: { bairro: 'Calçada', cidade: 'Salvador', uf: 'BA' },
    horarioEntrada: '07:00:00',
    horarioSaida: '13:00:00',
    atividades: ['Organizar arquivos'],
    requisitos: { semestreInicio: 3, semestreFinal: 7 },
    nivelEscolar: 'SU',
  });

  assert.ok(mapped);
  assert.equal(mapped.externalId, '6322617');
  assert.equal(mapped.company, 'CAFE VIDA');
  assert.equal(mapped.benefits, 'Restaurante no local');
  assert.match(mapped.requirements ?? '', /Cursos: Administrativa/);
  assert.equal(mapped.city, 'Salvador');
  assert.equal(mapped.state, 'BA');
  assert.equal(mapped.schedule, '07:00 às 13:00');
  assert.match(mapped.stipend ?? '', /774,06/);
  assert.equal(mapped.url, 'https://portal.ciee.org.br/quero-uma-vaga/?codigoVaga=6322617');
});

test('parseLinkedInSearchCards parses guest search HTML cards and strips tracking query params', () => {
  const html = `
    <li>
      <div class="base-card job-search-card" data-entity-urn="urn:li:jobPosting:4414522003">
        <a class="base-card__full-link" href="https://br.linkedin.com/jobs/view/estagio-ads-4414522003?position=1&trackingId=abc"></a>
        <div class="base-search-card__info">
          <h3 class="base-search-card__title">Estágio em Desenvolvimento (ADS)</h3>
          <h4 class="base-search-card__subtitle">Tech Bahia</h4>
          <span class="job-search-card__location">Salvador, BA</span>
          <time class="job-search-card__listdate" datetime="2026-12-08">Hoje</time>
        </div>
      </div>
    </li>
  `;
  const cards = parseLinkedInSearchCards(html);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].externalId, '4414522003');
  assert.equal(cards[0].company, 'Tech Bahia');
  assert.equal(cards[0].url, 'https://br.linkedin.com/jobs/view/estagio-ads-4414522003');
});

test('extractJobsFromEmailText extracts job alert URLs from quoted-printable emails', () => {
  const jobs = extractJobsFromEmailText({
    uid: 42,
    subject: 'Novas vagas: Estágio em Farmácia em Salvador',
    from: 'LinkedIn Job Alerts <jobs-noreply@linkedin.com>',
    rawBody:
      'Confira: https://www.linkedin.com/jobs/view/4414999999 =\r\ne candidate-se para Farm=C3=A1cia em Salvador.',
  });

  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].source, 'email');
  assert.equal(jobs[0].url, 'https://www.linkedin.com/jobs/view/4414999999');
});

test('resolveGupyCompanyName replaces generic titles like Oportunidades with formatted subdomain', () => {
  assert.equal(
    resolveGupyCompanyName('Oportunidades', 'https://bancorbras.gupy.io/job/123'),
    'Bancorbras',
  );
  assert.equal(
    resolveGupyCompanyName('Carreiras', 'https://carreiras-supergasbras.gupy.io/job/456'),
    'Supergasbras',
  );
  assert.equal(
    resolveGupyCompanyName('Santa Casa da Bahia', 'https://santacasaba.gupy.io/job/789'),
    'Santa Casa da Bahia',
  );
});

test('parseSuperEstagiosCards parses Superior jobs, ignores confidential placeholder, and respects level toggle', () => {
  const html = `
    <ul class="vg-grade">
      <li class="vg-vaga vg-vaga--sup" data-nivel="sup" data-bolsa="1621" data-id="325788">
        <div class="vg-vaga-topo"><span>Superior</span><span>Vaga nº 325788</span></div>
        <div class="vg-vaga-principal">
          <h3><a href="/vaga/325788">Engenharia Mecânica</a></h3>
          <p class="vg-vaga-onde">
            <span><span class="vg-sr">Empresa: </span>Rede SARAH</span>
            <span><span class="vg-sr">Local: </span>Salvador – BA</span>
            <span><span class="vg-sr">Carga horária: </span>4h por dia</span>
          </p>
        </div>
        <div class="vg-vaga-lado">
          <p class="vg-vaga-bolsa"><span class="vg-sr">Bolsa-auxílio: </span>R$ 1.621,00 <small>por mês</small></p>
          <a class="vg-vaga-cta" href="/vaga/325788">Candidatar-se</a>
        </div>
      </li>
      <li class="vg-vaga vg-vaga--sup" data-nivel="sup" data-bolsa="1240.5" data-id="327193">
        <div class="vg-vaga-topo"><span>Superior</span><span>Vaga nº 327193</span></div>
        <div class="vg-vaga-principal">
          <h3><a href="/vaga/327193">Ciências Contábeis</a></h3>
          <p class="vg-vaga-onde">
            <span><span class="vg-sr">Empresa: </span>Empresa confidencial</span>
            <span><span class="vg-sr">Local: </span>Salvador – BA</span>
            <span><span class="vg-sr">Carga horária: </span>6h por dia</span>
          </p>
        </div>
      </li>
      <li class="vg-vaga vg-vaga--med" data-nivel="med" data-bolsa="900" data-id="329116">
        <div class="vg-vaga-topo"><span>Médio</span><span>Vaga nº 329116</span></div>
        <div class="vg-vaga-principal">
          <h3><a href="/vaga/329116">Vaga de estágio</a></h3>
          <p class="vg-vaga-onde"><span><span class="vg-sr">Local: </span>Salvador – BA</span></p>
        </div>
      </li>
    </ul>
  `;

  const onlySup = parseSuperEstagiosCards(html, { higherEducationOnly: true });
  assert.equal(onlySup.length, 2);
  assert.equal(onlySup[0].source, 'superestagios');
  assert.equal(onlySup[0].externalId, '325788');
  assert.equal(onlySup[0].title, 'Estágio — Engenharia Mecânica');
  assert.equal(onlySup[0].company, 'Rede SARAH');
  assert.equal(onlySup[0].city, 'Salvador');
  assert.equal(onlySup[0].state, 'BA');
  assert.equal(onlySup[0].schedule, '4h por dia');
  assert.match(onlySup[0].stipend ?? '', /1\.621,00/);
  assert.equal(onlySup[0].url, 'https://www.superestagios.com.br/vaga/325788');
  assert.equal(onlySup[1].company, '');
  assert.match(onlySup[1].stipend ?? '', /1\.240,50/);

  const allLevels = parseSuperEstagiosCards(html, { higherEducationOnly: false });
  assert.equal(allLevels.length, 3);
});

test('parseSuperEstagiosDetail extracts benefits, transport allowance, neighborhood, schedule, and courses', () => {
  const html = `
    <table class="table">
      <tbody>
        <tr><td>Número da vaga:</td><td>325788</td></tr>
        <tr><td>Empresa:</td><td>Rede SARAH</td></tr>
        <tr><td>Cursos:</td><td>ENGENHARIA MECÂNICA</td></tr>
        <tr><td>Valor da bolsa:</td><td>R$ 1621,00</td></tr>
        <tr><td>Valor do auxilio transporte:</td><td>R$ 11,80 diário</td></tr>
        <tr><td>Bairro:</td><td>CAMINHO DAS ÁRVORES</td></tr>
        <tr><td>Cidade:</td><td>Salvador</td></tr>
        <tr><td>Estado:</td><td>BA</td></tr>
        <tr><td>Requisito:</td><td>Entre o 5º e o 9º período</td></tr>
        <tr><td>Período:</td><td>Vespertino - 4 horas diárias</td></tr>
        <tr><td>Horário:</td><td>Das 13:00 até 17:00</td></tr>
        <tr><td>Atividades a serem desenvolvidas:</td><td>Atividades a serem desenvolvidas: Apoio em engenharia hospitalar.</td></tr>
        <tr><td>Benefícios:</td><td>Alimentação no refeitório e uniforme.</td></tr>
      </tbody>
    </table>
  `;

  const det = parseSuperEstagiosDetail(html);
  assert.equal(det.company, 'Rede SARAH');
  assert.equal(det.courses, 'ENGENHARIA MECÂNICA');
  assert.equal(det.neighborhood, 'CAMINHO DAS ÁRVORES');
  assert.match(det.stipend ?? '', /1621,00/);
  assert.equal(
    det.benefits,
    'Auxílio transporte: R$ 11,80 diário • Alimentação no refeitório e uniforme.',
  );
  assert.equal(det.schedule, 'Das 13:00 até 17:00 (Vespertino - 4 horas diárias)');
  assert.match(det.requirements ?? '', /Entre o 5º e o 9º período/);
  assert.match(det.description ?? '', /Apoio em engenharia hospitalar/);
  assert.equal(det.description?.includes('Cursos aceitos:'), false);

  // "acesso remoto" / "presencial ou remoto" inside duties must NOT flip an on-site job to remote
  assert.equal(
    detectSuperEstagiosModality('Prestar suporte via acesso remoto (roteadores, Wi-Fi).'),
    'presencial',
  );
  assert.equal(
    detectSuperEstagiosModality('Suporte técnico aos colaboradores (presencial ou remoto).'),
    'presencial',
  );
  assert.equal(
    detectSuperEstagiosModality('Modalidade de trabalho: 100% remoto (home office).'),
    'remoto',
  );
  assert.equal(detectSuperEstagiosModality('Regime híbrido em Salvador.'), 'hibrido');
});

test('mapIelJob maps public IEL Bahia JSON payload, extracts courses/stipend, and respects higherEducationOnly', () => {
  const gradJob = mapIelJob(
    {
      numeroVaga: 29014,
      tipoVaga: 'Estágio',
      modalidade: 'Presencial',
      tituloVaga: 'Oportunidade na área Tecnologia da Informação',
      cidade: 'SALVADOR',
      empresa: 'SENAI',
      valor: '1.078,00',
      beneficios: 'Vale Alimentação ',
      horario: '08:00 às 12:00 e 13:00 às 15:00',
      atividades: 'Apoiar no desenvolvimento web.',
      preRequisitos: 'Cursando a partir do 3º semestre.',
      areaAtuacao: 'TI / Desenvolvimento',
      linkVaga: 'https://candidato.ielbahia.com.br/Login/Vaga?id=29014',
      vagaNivelCurso: [{ nivelNome: 'GRADUAÇÃO' }],
      vagaCurso: [
        { nomeCurso: 'ENGENHARIA DA COMPUTAÇÃO' },
        { nomeCurso: 'ENGENHARIA DE SOFTWARE' },
      ],
    },
    { higherEducationOnly: true },
  );

  assert.ok(gradJob);
  assert.equal(gradJob.source, 'iel');
  assert.equal(gradJob.sourceLabel, 'IEL Bahia');
  assert.equal(gradJob.externalId, '29014');
  assert.equal(gradJob.company, 'SENAI');
  assert.equal(gradJob.city, 'Salvador');
  assert.equal(gradJob.state, 'BA');
  assert.equal(gradJob.locationLabel, 'Salvador - BA');
  assert.equal(gradJob.modality, 'presencial');
  assert.match(gradJob.stipend ?? '', /1\.078,00/);
  assert.equal(gradJob.benefits, 'Vale Alimentação');
  assert.match(gradJob.requirements ?? '', /Cursos: ENGENHARIA DA COMPUTAÇÃO, ENGENHARIA DE SOFTWARE/);

  const techRaw = {
    numeroVaga: 29011,
    tipoVaga: 'Estágio',
    tituloVaga: 'Oportunidade Administrativa',
    cidade: 'SALVADOR',
    empresa: 'Confidencial',
    valor: 'A combinar',
    vagaNivelCurso: [{ nivelNome: 'TÉCNICO' }],
    vagaCurso: [{ nomeCurso: 'TÉCNICO EM ADMINISTRAÇÃO' }],
  };
  assert.equal(mapIelJob(techRaw, { higherEducationOnly: true }), null);
  const techAllowed = mapIelJob(techRaw, { higherEducationOnly: false });
  assert.ok(techAllowed);
  assert.equal(techAllowed.company, '');
  assert.equal(techAllowed.stipend, undefined);

  // Graduação job must strip stray "TÉCNICO EM ..." courses and prioritize readable activities over "Área:"
  const sebraeRaw = {
    numeroVaga: 29065,
    tipoVaga: 'Estágio',
    modalidade: 'Presencial',
    tituloVaga: 'Oportunidade na área Contábil ',
    cidade: 'SALVADOR',
    empresa: 'SEBRAE',
    valor: '1.621,00',
    beneficios: '',
    horario: '13:30 às 17:30',
    areaAtuacao: 'ADMINISTRATIVO, ECONOMIA, CONTABILIDADE',
    preRequisitos:
      '- Estar cursando o ensino Superior Administração, Ciências Contábeis ou Economia a partir 2º ao 4º semestre;',
    atividades: 'APOIO AO LANÇAMENTO DE CONSULTORIAS EM TI E CRM.',
    vagaNivelCurso: [{ nivelNome: 'GRADUAÇÃO' }],
    vagaCurso: [
      { nomeCurso: 'CIÊNCIAS CONTÁBEIS' },
      { nomeCurso: 'ADMINISTRAÇÃO COM HABILITAÇÃO EM ADMINISTRAÇÃO DE EMPRESAS' },
      { nomeCurso: 'TÉCNICO EM ADMINISTRAÇÃO' },
    ],
  };
  const sebraeMapped = mapIelJob(sebraeRaw, { higherEducationOnly: true });
  assert.ok(sebraeMapped);
  assert.equal(sebraeMapped.requirements?.includes('TÉCNICO EM ADMINISTRAÇÃO'), false);
  assert.equal(sebraeMapped.description?.startsWith('Área:'), false);
  assert.match(sebraeMapped.description ?? '', /Apoio ao lançamento de consultorias em TI e CRM\./);
  assert.deepEqual(sebraeMapped.displayCourses, [
    'Administração',
    'Ciências Contábeis',
    'Economia',
  ]);

  // Compound Brazilian degree names like "Publicidade e Propaganda" must stay intact
  const mktMapped = mapIelJob(
    {
      numeroVaga: 29102,
      tipoVaga: 'Estágio',
      tituloVaga: 'Oportunidade na área de Marketing',
      cidade: 'SALVADOR',
      empresa: 'SEBRAE',
      preRequisitos:
        '- Estar cursando o Ensino Superior em Marketing, Comunicação Social, Publicidade e Propaganda ou áreas correlatas a partir do 3º semestre;',
      vagaNivelCurso: [{ nivelNome: 'GRADUAÇÃO' }],
      vagaCurso: [{ nomeCurso: 'MARKETING' }, { nomeCurso: 'PUBLICIDADE E PROPAGANDA' }],
    },
    { higherEducationOnly: true },
  );
  assert.ok(mktMapped);
  assert.deepEqual(mktMapped.displayCourses, [
    'Marketing',
    'Comunicação Social',
    'Publicidade e Propaganda',
  ]);
});

test('mapEmpregareJob and parseEmpregareDetailHtml map public Empregare API & JobPosting HTML cleanly', () => {
  assert.equal(
    extractEmpregareIdFromUrl('https://www.empregare.com/pt-br/vaga-estagio-adm_190630'),
    '190630',
  );
  assert.equal(extractEmpregareIdFromUrl('https://www.empregare.com/v186658?confirmar=1'), '186658');
  assert.match(normalizeEmpregareStipend('R$ 0,01 até R$ 1.125,69') ?? '', /1\.125,69/);
  assert.equal(normalizeEmpregareStipend('R$ 0,01 até R$ 1.125,69')?.includes('0,01'), false);

  const mappedBa = mapEmpregareJob({
    id: 190630,
    url: 'vaga-estagio-em-administracao_190630',
    titulo: 'Estágio em Administração e Ciências Contábeis',
    chamada: 'Auxiliar na análise de processos administrativos e contábeis.',
    salario: 'R$ 0,01 até R$ 1.125,69',
    nivel: 'Estágio',
    empresa: 'FUNASA/BA',
    trabalhoRemoto: 'Presencial',
    trabalhoRemotoTexto: 'Presencial',
    recrutamentoCego: 'False',
    cidades: ['Salvador, BA, BR'],
    dataCadastro: '2026-11-27 00:00',
    status: 'Aberta',
  });
  assert.ok(mappedBa);
  assert.equal(mappedBa.source, 'empregare');
  assert.equal(mappedBa.externalId, '190630');
  assert.equal(mappedBa.city, 'Salvador');
  assert.equal(mappedBa.state, 'BA');
  assert.equal(mappedBa.locationLabel, 'Salvador - BA');
  assert.equal(mappedBa.modality, 'presencial');
  assert.match(mappedBa.stipend ?? '', /1\.125,69/);
  assert.equal(mappedBa.url, 'https://www.empregare.com/pt-br/vaga-estagio-em-administracao_190630');

  const mappedRemote = mapEmpregareJob({
    id: 193366,
    url: 'vaga-estagiario-de-dados_193366',
    titulo: 'ESTAGIÁRIO DE DADOS',
    salario: 'R$ 1.000,00',
    empresa: 'Águia Branca',
    trabalhoRemoto: 'TotalmenteRemoto',
    trabalhoRemotoTexto: 'Totalmente Remoto',
    cidades: ['Totalmente Remoto'],
    status: 'Aberta',
  });
  assert.ok(mappedRemote);
  assert.equal(mappedRemote.modality, 'remoto');
  assert.equal(mappedRemote.locationLabel, 'Remoto');

  const detailHtml = `
    <html>
      <head>
        <link rel="canonical" href="https://www.empregare.com/pt-br/vaga-estagio-manutencao_186658" />
        <meta property="og:description" content="Vaga de Estágio. R$ 1.193,40. Modalidade de trabalho Presencial em LIMIAR" />
        <script type="application/ld+json">${JSON.stringify({
          '@context': 'http://schema.org',
          '@type': 'JobPosting',
          identifier: { value: '186658' },
          title: 'Estágio de Manutenção',
          baseSalary: { currency: 'BRL', value: { value: 1193.4, unitText: 'MONTH' } },
          jobBenefits: 'Refeição no local, Seguro de Vida, Vale-transporte',
          hiringOrganization: { name: 'LIMIAR ALIMENTOS' },
          jobLocation: [{ address: { addressLocality: 'Salvador', addressRegion: 'BA' } }],
          description: '<p>Auxiliar na manutenção preventiva e corretiva.</p>',
          url: 'https://www.empregare.com/pt-br/vaga-estagio-manutencao_186658',
        })}</script>
      </head>
      <body>
        <main>
          <h1>Estágio de Manutenção - Engenharia Mecânica</h1>
          <p>Horário: 08:00h às 13:00h</p>
          <h3>Requisitos</h3>
          <p>Cursando Engenharia Mecânica ou Controle e Automação.</p>
          <h3>Benefícios</h3>
          <p>Refeição no local · Vale-transporte</p>
        </main>
      </body>
    </html>
  `;
  const detail = parseEmpregareDetailHtml(detailHtml, 'https://www.empregare.com/v186658');
  assert.equal(detail.title, 'Estágio de Manutenção - Engenharia Mecânica');
  assert.equal(detail.company, 'LIMIAR ALIMENTOS');
  assert.equal(detail.locationLabel, 'Salvador - BA');
  assert.equal(detail.modality, 'presencial');
  assert.match(detail.stipend ?? '', /1\.193,40/);
  assert.equal(detail.benefits, 'Refeição no local, Seguro de Vida, Vale-transporte');
  assert.equal(detail.schedule, '08:00 às 13:00');
  assert.match(detail.requirements ?? '', /Engenharia Mecânica/);

  // Empregare email alert URLs are recognized too
  const emailJobs = extractJobsFromEmailText({
    uid: 99,
    subject: 'Nova vaga de estágio em Salvador',
    from: 'EMPREGARE <alertas@empregare.com>',
    rawBody: 'Confira: https://www.empregare.com/pt-br/vaga-estagio-manutencao_186658',
  });
  assert.equal(emailJobs.length, 1);
  assert.equal(emailJobs[0].sourceLabel, 'Empregare (E-mail)');
  assert.equal(emailJobs[0].url, 'https://www.empregare.com/pt-br/vaga-estagio-manutencao_186658');
});

test('normalizeGupyText, extractGupySummary, and parseGupyDetailHtml strip company intros and preserve metadata', () => {
  // 1. Rede D'Or glued headings & punctuation
  const redeDorRaw =
    'Estamos em busca de estudantes para nosso Banco de Talentos de Estagiário(a) em Administração, vivenciando uma experiência prática intensa, com participação ativa na rotina da maior empresa de saúde da América Latina.As oportunidades surgem ao longo do ano.Responsabilidades e atribuiçõesApoiar o processo de aquisição de materiais;Solicitar orçamentos aos fornecedores;Auxiliar na emissão de pedidos de compra.Requisitos e qualificaçõesCurso elegível: Graduação em Administração ou Ciências Contábeis;';
  const redeDorNorm = normalizeGupyText(redeDorRaw);
  assert.match(redeDorNorm, /Latina\. As oportunidades/);
  assert.match(redeDorNorm, /materiais; Solicitar/);
  assert.match(redeDorNorm, /Curso elegível:/);
  const redeDorSummary = extractGupySummary(redeDorRaw);
  assert.ok(redeDorSummary);
  assert.equal(redeDorSummary.startsWith('Apoiar o processo de aquisição de materiais'), true);
  assert.equal(redeDorSummary.includes('América Latina'), false);

  // 2. Santa Casa institutional Mission/Vision intro
  const santaCasaRaw =
    'Somos uma instituição que tem a tradição e inovação como pilares. Negócio: Cuidar da pessoa. Missão: Desenvolver ações. Visão: Ser reconhecida.\n\nResponsabilidades e atribuições\nAtuar como suporte ao setor de Análise de Contas Médicas; Apoiar o processo de conferência.';
  const santaCasaSummary = extractGupySummary(santaCasaRaw);
  assert.ok(santaCasaSummary);
  assert.equal(santaCasaSummary.startsWith('Atuar como suporte ao setor de Análise de Contas Médicas'), true);
  assert.equal(santaCasaSummary.includes('Missão:'), false);

  // 3. Rede Américas URL glued directly to Responsabilidades heading + inner "Atividades da Vaga:" label
  const americasRaw =
    'A Rede Américas é a segunda maior rede hospitalar do Brasil.🔗 Saiba mais: www.saudeamericas.com.brResponsabilidades e atribuiçõesAtividades da Vaga:&nbsp;&nbsp;Administrativas, arquivo e digitalização de documentos, atendimento a clientes.Requisitos e qualificações- Cursando Administração.Informações adicionaisBolsa estágio: R$ 955,00;Total Pass';
  const americasSummary = extractGupySummary(americasRaw);
  assert.ok(americasSummary);
  assert.equal(americasSummary.startsWith('Administrativas, arquivo e digitalização'), true);
  assert.equal(americasSummary.includes('segunda maior rede hospitalar'), false);

  // 4. Braskem with no duties section falls back to Requisitos e qualificações (skipping company intro)
  const braskemRaw =
    'A Braskem é uma das maiores petroquímicas do mundo. 45 vagas em 7 cidades RS, BA, AL, SP e RJ\n\nRequisitos e qualificaçõesRequisitos:&nbsp;Ser maior de 18 anos;Ter disponibilidade para 8h diárias;';
  const braskemSummary = extractGupySummary(braskemRaw);
  assert.ok(braskemSummary);
  assert.equal(braskemSummary.startsWith('Ser maior de 18 anos'), true);
  assert.equal(braskemSummary.includes('maiores petroquímicas'), false);

  // 5. Gupy detail page __NEXT_DATA__.props.pageProps.job skips company blurb in description
  const detailPayload = {
    props: {
      pageProps: {
        canonicalUrl: 'https://empresa.gupy.io/job/eyJqb2JJZCI6MTIzNDU2fQ==',
        job: {
          id: 123456,
          name: 'Estágio em Administração',
          description: '<p>A Empresa Exemplo é líder no setor desde 1990.</p>',
          responsibilities: '<ul><li>Organizar planilhas financeiras;</li><li>Emitir relatórios mensais.</li></ul>',
          prerequisites: '<ul><li>Cursando Administração a partir do 3º período.</li></ul>',
          additionalInformation: '<p>Bolsa auxílio: R$ 1.200,00; Vale-Transporte; Horário: 08:00 às 14:00</p>',
          addressCity: 'Salvador',
          addressStateShortName: 'BA',
          workplaceType: 'hybrid',
          careerPage: { name: 'Oportunidades' },
        },
      },
    },
  };
  const detailHtml = `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(detailPayload)}</script></body></html>`;
  const detail = parseGupyDetailHtml(detailHtml, detailPayload.props.pageProps.canonicalUrl);
  assert.equal(detail.company, 'Empresa');
  assert.equal(detail.locationLabel, 'Salvador - BA');
  assert.equal(detail.modality, 'hibrido');
  assert.match(detail.summary ?? '', /^Organizar planilhas financeiras;/);
  assert.equal(detail.summary?.includes('líder no setor'), false);
  assert.match(detail.stipend ?? '', /1\.200,00/);
  assert.match(detail.benefits ?? '', /Vale-Transporte/);
  assert.equal(detail.schedule, '08:00 às 14:00');

  // 6. Mid-sentence phrase "Como será seu dia a dia:" must NOT truncate responsibilities
  const tecnoSpeedRaw =
    'Quer dar o start na sua carreira aqui na TecnoSpeed?\n\nResponsabilidades e atribuições\n🚀 Como será seu dia a dia:Mergulhar na área: construir base teórica e prática em Consultoria Técnica, integração de sistemas e APIs.\n\nRequisitos e qualificações\nEstar cursando graduação em TI.';
  const tecnoSpeedSummary = extractGupySummary(tecnoSpeedRaw);
  assert.ok(tecnoSpeedSummary);
  assert.equal(tecnoSpeedSummary.startsWith('Mergulhar na área:'), true);

  // 7. Closed/old 2022 Gupy listing and past deadlines must be rejected
  assert.equal(
    isGupyJobActive({ publishedDate: '2022-06-20T20:39:36.000Z', applicationDeadline: undefined }, Date.parse('2026-12-29T00:00:00Z')),
    false,
  );
  assert.equal(
    isGupyJobActive({ publishedDate: '2026-12-20T00:00:00Z', applicationDeadline: '2026-12-25' }, Date.parse('2026-12-29T00:00:00Z')),
    false,
  );
  assert.equal(
    isGupyJobActive({ publishedDate: '2026-12-20T00:00:00Z', applicationDeadline: '2027-01-15' }, Date.parse('2026-12-29T00:00:00Z')),
    true,
  );
});

test('extractJobsFromEmailText decodes Outlook-forwarded base64 MIME LinkedIn alerts and deduplicates clean URLs', () => {
  const plain =
    'De: LinkedIn <jobs-noreply@linkedin.com>\n' +
    'Assunto: Jefferson, candidate-se à vaga de Estágio em IA (Automações e Agentes) na Líber e mais\n\n' +
    'Confira a vaga em Salvador - BA https://www.linkedin.com/comm/jobs/view/4504937983?trk=logo';
  const html =
    '<p>De: LinkedIn &lt;jobs-noreply@linkedin.com&gt;</p>' +
    '<a href="https://www.linkedin.com/comm/jobs/view/4504937983?trackingId=&amp;lipi=abc&amp;trk=card">Ver vaga</a>' +
    '<a href="https://www.linkedin.com/comm/jobs/view/4504937983?trackingId=&amp;lipi=xyz&amp;trk=btn">Candidatar</a>';
  const boundary = '_000_testboundary_';
  const rawMime = [
    'From: Jefferson Menezes <jeffersonmenezes09@outlook.com>',
    'Subject: ENC: Jefferson, candidate-se à vaga de Estágio em IA (Automações e Agentes) na Líber e mais',
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(plain, 'utf-8').toString('base64'),
    `--${boundary}`,
    'Content-Type: text/html; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(html, 'utf-8').toString('base64'),
    `--${boundary}--`,
  ].join('\r\n');

  const jobs = extractJobsFromEmailText({
    uid: 73,
    subject: 'ENC: Jefferson, candidate-se à vaga de Estágio em IA (Automações e Agentes) na Líber e mais',
    from: 'Jefferson Menezes <jeffersonmenezes09@outlook.com>',
    rawBody: rawMime,
  });

  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].sourceLabel, 'LinkedIn (E-mail)');
  assert.equal(jobs[0].externalId, 'linkedin:4504937983');
  assert.equal(jobs[0].title, 'Estágio em IA (Automações e Agentes)');
  assert.equal(jobs[0].company, 'Líber');
  assert.equal(jobs[0].url, 'https://www.linkedin.com/jobs/view/4504937983');
});

test('mapAdzunaJob and mapJobicyJob map API payloads cleanly and filter non-intern/stale items', () => {
  const now = Date.parse('2026-12-29T12:00:00Z');

  const adz = mapAdzunaJob(
    {
      id: '998877',
      title: '<strong>Estágio em Engenharia Mecânica</strong>',
      description: 'Apoio à manutenção industrial. Vale-Transporte.',
      redirect_url: 'https://www.adzuna.com.br/land/ad/998877',
      created: '2026-12-20T10:00:00Z',
      salary_min: 1200,
      salary_max: 1500,
      company: { display_name: 'Indústria Bahia' },
      location: { display_name: 'Salvador, Bahia', area: ['Brasil', 'Bahia', 'Salvador'] },
    },
    'br',
    now,
  );
  assert.ok(adz);
  assert.equal(adz.source, 'adzuna');
  assert.equal(adz.title, 'Estágio em Engenharia Mecânica');
  assert.equal(adz.company, 'Indústria Bahia');
  assert.equal(adz.city, 'Salvador');
  assert.equal(adz.state, 'Bahia');
  assert.match(adz.stipend ?? '', /1\.200,00 a .*1\.500,00/);
  assert.match(adz.benefits ?? '', /Vale-Transporte/);

  assert.equal(
    mapAdzunaJob(
      {
        id: '111',
        title: 'Estágio antigo',
        redirect_url: 'https://www.adzuna.com.br/land/ad/111',
        created: '2024-01-01T00:00:00Z',
      },
      'br',
      now,
    ),
    null,
  );

  const jobicyIntern = mapJobicyJob(
    {
      id: 7788,
      jobTitle: 'Events & Community Intern (Brazil)',
      companyName: 'Global Remote Co',
      jobGeo: 'Brazil',
      jobType: ['Internship'],
      jobDescription: '<p>Remote internship supporting community events.</p>',
      url: 'https://jobicy.com/jobs/7788-events-community-intern-brazil',
      pubDate: '2026-12-22T09:00:00Z',
    },
    { internshipsOnly: true, nowMs: now },
  );
  assert.ok(jobicyIntern);
  assert.equal(jobicyIntern.source, 'jobicy');
  assert.equal(jobicyIntern.sourceLabel, 'Jobicy');
  assert.equal(jobicyIntern.modality, 'remoto');
  assert.equal(jobicyIntern.locationLabel, 'Remoto (Brazil)'.replace('Brazil', 'Brasil'));

  const jobicySenior = mapJobicyJob(
    {
      id: 7789,
      jobTitle: 'Sr. Product Engineer, Internal Tools - LATAM',
      companyName: 'Tech Co',
      jobGeo: 'LATAM',
      jobType: ['Full-Time'],
      url: 'https://jobicy.com/jobs/7789-sr-engineer',
      pubDate: '2026-12-22T09:00:00Z',
    },
    { internshipsOnly: true, nowMs: now },
  );
  assert.equal(jobicySenior, null, 'Word "Internal" must NOT pass whole-word intern filter');
});
