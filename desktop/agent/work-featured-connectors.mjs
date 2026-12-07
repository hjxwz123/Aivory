/**
 * Connectors that sign in with an account but that no catalog lists with
 * their address: not the MCP Registry, and only a few of them, or only in
 * their key form, in the directories of ModelScope and Tencent Cloud (the
 * others have no API or need a key of their own). Their names and addresses
 * ship with the app and come first in 发现 › 全部连接器 (work-registry.mjs);
 * `name` is the connector's name in mcp.json.
 *
 * Each address was checked on 2026-12-07 the way Aivory signs in: without an
 * account it answers 401, it names an authorization server that registers
 * clients, registering as Aivory succeeds, and the authorization page leads to
 * the service's own sign-in page. Tencent Meeting is left out: it registers
 * only clients it has approved. Tencent Docs' icon is the one on Tencent
 * Cloud's MCP plaza; the others are the services' own site icons.
 */

const text = (zh, zhHant, en, ja, fr) => ({ zh, 'zh-Hant': zhHant, en, ja, fr })

export const FEATURED_CONNECTORS = [
  {
    id: 'com.qq.docs/mcp', name: 'tencent-docs', url: 'https://docs.qq.com/openapi/mcp', site: 'https://docs.qq.com/', author: 'docs.qq.com',
    logo: 'https://developer.qcloudimg.com/operation/attachment/900005/20260310-5b0356a0.png',
    names: text('腾讯文档', '騰訊文檔', 'Tencent Docs', 'Tencent Docs', 'Tencent Docs'),
    descriptions: text(
      '创建、查询和编辑在线文档、表格、幻灯片和智能表格。',
      '建立、查詢和編輯線上文件、表格、簡報和智慧表格。',
      'Create, find and edit online documents, sheets, slides and smart sheets.',
      'オンラインのドキュメント、表、スライド、スマートシートを作成・検索・編集します。',
      'Créez, trouvez et modifiez documents, feuilles, présentations et feuilles intelligentes en ligne.'),
  },
  {
    id: 'com.weiyun/mcp', name: 'weiyun', url: 'https://www.weiyun.com/api/v3/mcpserver', site: 'https://www.weiyun.com/', author: 'weiyun.com',
    logo: 'https://img.weiyun.com/vipstyle/nr/box/img/favicon.ico',
    names: text('腾讯微云', '騰訊微雲', 'Weiyun', 'Weiyun', 'Weiyun'),
    descriptions: text(
      '搜索、浏览和管理微云里的文件。',
      '搜尋、瀏覽和管理微雲裡的檔案。',
      'Search, browse and manage the files in your Weiyun cloud drive.',
      'Weiyun クラウドドライブのファイルを検索・閲覧・管理します。',
      'Recherchez, parcourez et gérez les fichiers de votre espace Weiyun.'),
  },
  {
    id: 'com.lexiang-app/mcp', name: 'lexiang', url: 'https://mcp.lexiang-app.com/mcp', site: 'https://lexiangla.com/', author: 'lexiangla.com',
    logo: 'https://lexiang.tencent.com/favicon.ico',
    names: text('腾讯乐享', '騰訊樂享', 'Tencent LeXiang', 'Tencent LeXiang', 'Tencent LeXiang'),
    descriptions: text(
      '搜索和读取企业知识库里的文档与内容。',
      '搜尋和讀取企業知識庫裡的文件與內容。',
      'Search and read the documents in your company knowledge base.',
      '社内ナレッジベースのドキュメントを検索して読み取ります。',
      'Recherchez et lisez les documents de la base de connaissances de votre entreprise.'),
  },
  {
    id: 'cn.feishu/mcp', name: 'feishu', url: 'https://mcp.feishu.cn/mcp', site: 'https://www.feishu.cn/', author: 'feishu.cn',
    logo: 'https://p16-hera-overseas.larksuitecdn.com/tos-mya-i-lojyj5t9n9/c801a0760aef41dc9835bb36a61400eb.png~tplv-lojyj5t9n9-origin.image',
    names: text('飞书', '飛書', 'Feishu', 'Feishu', 'Feishu'),
    descriptions: text(
      '读写飞书云文档、多维表格、日历和消息。',
      '讀寫飛書雲文件、多維表格、行事曆和訊息。',
      'Read and write Feishu docs, Base, calendars and messages.',
      'Feishu のドキュメント、Base、カレンダー、メッセージを読み書きします。',
      'Lisez et modifiez documents, Base, agendas et messages Feishu.'),
  },
  {
    id: 'cn.feishu.project/mcp', name: 'feishu-project', url: 'https://project.feishu.cn/mcp_server/v1', site: 'https://project.feishu.cn/', author: 'project.feishu.cn',
    logo: 'https://sf3-cn.feishucdn.com/obj/meego-static/front/static/20251121-114942.png',
    names: text('飞书项目', '飛書專案', 'Feishu Project', 'Feishu Project', 'Feishu Project'),
    descriptions: text(
      '查询和更新飞书项目里的工作项。',
      '查詢和更新飛書專案裡的工作項目。',
      'Look up and update work items in Feishu Project.',
      'Feishu Project の作業項目を確認・更新します。',
      'Consultez et mettez à jour les éléments de travail de Feishu Project.'),
  },
  {
    id: 'com.larksuite/mcp', name: 'lark', url: 'https://mcp.larksuite.com/mcp', site: 'https://www.larksuite.com/', author: 'larksuite.com',
    logo: 'https://p16-hera-overseas.larksuitecdn.com/tos-mya-i-lojyj5t9n9/c801a0760aef41dc9835bb36a61400eb.png~tplv-lojyj5t9n9-origin.image',
    names: text('Lark', 'Lark', 'Lark', 'Lark', 'Lark'),
    descriptions: text(
      '飞书国际版：读写 Lark 文档、多维表格、日历和消息。',
      '飛書國際版：讀寫 Lark 文件、多維表格、行事曆和訊息。',
      'Read and write Lark docs, Base, calendars and messages.',
      'Lark のドキュメント、Base、カレンダー、メッセージを読み書きします。',
      'Lisez et modifiez documents, Base, agendas et messages Lark.'),
  },
  {
    id: 'com.aliyun.openapi/mcp', name: 'aliyun', url: 'https://openapi-mcp.cn-hangzhou.aliyuncs.com/mcp', site: 'https://www.aliyun.com/', author: 'aliyun.com',
    logo: 'https://img.alicdn.com/tfs/TB1ugg7M9zqK1RjSZPxXXc4tVXa-32-32.png',
    names: text('阿里云', '阿里雲', 'Alibaba Cloud', 'Alibaba Cloud', 'Alibaba Cloud'),
    descriptions: text(
      '通过阿里云 OpenAPI 查询和管理你的云资源。',
      '透過阿里雲 OpenAPI 查詢和管理你的雲端資源。',
      'Look up and manage your cloud resources through Alibaba Cloud OpenAPI.',
      'Alibaba Cloud OpenAPI でクラウドリソースを確認・管理します。',
      'Consultez et gérez vos ressources cloud via l’OpenAPI d’Alibaba Cloud.'),
  },
  {
    id: 'com.jiandaoyun/mcp', name: 'jiandaoyun', url: 'https://mcp.jiandaoyun.com/mcp', site: 'https://www.jiandaoyun.com/', author: 'jiandaoyun.com',
    logo: 'https://www.jiandaoyun.com/favicon.ico',
    names: text('简道云', '簡道雲', 'Jiandaoyun', 'Jiandaoyun', 'Jiandaoyun'),
    descriptions: text(
      '查看简道云里的应用、表单、数据和待办。',
      '查看簡道雲裡的應用、表單、資料和待辦。',
      'View the apps, forms, data and to-dos in Jiandaoyun.',
      'Jiandaoyun のアプリ、フォーム、データ、ToDo を確認します。',
      'Consultez applications, formulaires, données et tâches dans Jiandaoyun.'),
  },
  {
    id: 'com.h3yun/mcp', name: 'h3yun', url: 'https://www.h3yun.com/v1/agent/mcp', site: 'https://www.h3yun.com/', author: 'h3yun.com',
    logo: 'https://www.h3yun.com/site/favicon.ico',
    names: text('氚云', '氚雲', 'H3 Yun', 'H3 Yun', 'H3 Yun'),
    descriptions: text(
      '查询和处理氚云应用里的表单与数据。',
      '查詢和處理氚雲應用裡的表單與資料。',
      'Look up and work with the forms and data in your H3 Yun apps.',
      'H3 Yun アプリのフォームとデータを確認・処理します。',
      'Consultez et traitez formulaires et données de vos applications H3 Yun.'),
  },
  {
    id: 'net.jinshuju/mcp', name: 'jinshuju', url: 'https://jinshuju.net/mcp', site: 'https://jinshuju.net/', author: 'jinshuju.net',
    logo: 'https://jinshuju.net/apple-touch-icon.png',
    names: text('金数据', '金數據', 'Jinshuju', 'Jinshuju', 'Jinshuju'),
    descriptions: text(
      '创建和管理表单，查看收集到的数据。',
      '建立和管理表單，查看收集到的資料。',
      'Create and manage forms and review the entries they collect.',
      'フォームを作成・管理し、集まった回答を確認します。',
      'Créez et gérez des formulaires et consultez les réponses reçues.'),
  },
  {
    id: 'com.dida365/mcp', name: 'dida365', url: 'https://mcp.dida365.com', site: 'https://dida365.com/', author: 'dida365.com',
    logo: 'https://cncdn.dida365.com/web/static/img/apple-touch-icon-180x180.png',
    names: text('滴答清单', '滴答清單', 'Dida365', 'Dida365', 'Dida365'),
    descriptions: text(
      '管理任务、清单、习惯和专注记录。',
      '管理任務、清單、習慣和專注紀錄。',
      'Manage tasks, lists, habits and focus records.',
      'タスク、リスト、習慣、集中記録を管理します。',
      'Gérez tâches, listes, habitudes et sessions de concentration.'),
  },
  {
    id: 'cc.modao/mcp', name: 'modao', url: 'https://modao.cc/agent-py/ai/mcp', site: 'https://modao.cc/', author: 'modao.cc',
    logo: 'https://modao.cc/favicon.ico',
    names: text('墨刀', '墨刀', 'Modao', 'Modao', 'Modao'),
    descriptions: text(
      '生成产品原型、页面和需求文档。',
      '產生產品原型、頁面和需求文件。',
      'Generate product prototypes, pages and requirement documents.',
      'プロダクトのプロトタイプ、画面、要件ドキュメントを生成します。',
      'Générez prototypes, pages et documents de spécifications.'),
  },
  {
    id: 'cn.pixso/mcp', name: 'pixso', url: 'https://pixso.cn/mcp', site: 'https://pixso.cn/', author: 'pixso.cn',
    logo: 'https://cms.pixso.cn/images/favicon.ico',
    names: text('Pixso', 'Pixso', 'Pixso', 'Pixso', 'Pixso'),
    descriptions: text(
      '读取 Pixso 设计稿，把设计转成代码。',
      '讀取 Pixso 設計稿，把設計轉成程式碼。',
      'Read Pixso designs and turn them into code.',
      'Pixso のデザインを読み取り、コードに変換します。',
      'Lisez vos maquettes Pixso et transformez-les en code.'),
  },
  {
    id: 'com.qcc.agent/company', name: 'qichacha', url: 'https://agent.qcc.com/mcp/company/stream', site: 'https://www.qcc.com/', author: 'qcc.com',
    logo: 'https://qcc-static.qcc.com/resources/web/omaterial/favicon.png',
    names: text('企查查', '企查查', 'Qichacha', 'Qichacha', 'Qichacha'),
    descriptions: text(
      '查询企业工商信息。按调用次数计费。',
      '查詢企業工商資訊。依呼叫次數計費。',
      'Look up company registration records. Billed per call.',
      '企業の登記情報を調べます。呼び出しごとに課金されます。',
      'Consultez les informations d’immatriculation des entreprises. Facturé à l’appel.'),
  },
  {
    id: 'com.chineselaw.open/law', name: 'yuandian-law', url: 'https://open.chineselaw.com/mcp/law/stream', site: 'https://www.chineselaw.com/', author: 'chineselaw.com',
    logo: 'https://www.chineselaw.com/favicon.ico',
    names: text('华宇元典', '華宇元典', 'Yuandian Law', 'Yuandian Law', 'Yuandian Law'),
    descriptions: text(
      '检索中国法律法规。',
      '檢索中國法律法規。',
      'Search Chinese laws and regulations.',
      '中国の法令を検索します。',
      'Recherchez dans les lois et règlements chinois.'),
  },
  {
    id: 'cn.tuniu.openapi/hotel', name: 'tuniu-hotel', url: 'https://openapi.tuniu.cn/mcp/hotel', site: 'https://www.tuniu.com/', author: 'tuniu.com',
    logo: 'https://www.tuniu.com/favicon.ico',
    names: text('途牛酒店', '途牛酒店', 'Tuniu Hotels', 'Tuniu Hotels', 'Tuniu Hotels'),
    descriptions: text(
      '搜索酒店，查看房型和价格。',
      '搜尋飯店，查看房型和價格。',
      'Search hotels and see their rooms and prices.',
      'ホテルを検索し、客室と料金を確認します。',
      'Recherchez des hôtels et consultez chambres et tarifs.'),
  },
]
