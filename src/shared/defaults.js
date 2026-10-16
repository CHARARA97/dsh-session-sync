/**
 * 配置默认值与内置忽略清单。
 *
 * 从旧 lib/engine.js 的 33–147 行原样迁移：这些字符串是对外行为的一部分
 * （写进用户 `.gitignore` 的内容、界面上显示的字段），不能随手改写。
 */

export const DEFAULT_CONFIG = {
  remote: '',
  branch: 'main',
  proxy: '',
  autoRepo: true,
  repoName: 'dsh-sync',
  repoOwner: '',
  repoDescription: '',
  gitUserName: 'dsh-chat-sync',
  gitUserEmail: 'dsh-chat-sync@localhost',
  commitMessage: 'dsh-chat-sync',
  workspaceBranchPrefix: 'ws',
  workspaceExtraIgnore: ['node_modules', '.pnpm-store', '.npm-cache', '.venv', 'dist', 'build'],
  /** 是否在侧栏左下角显示「会话同步」按钮（纯界面偏好，存在 chat-sync.json 里） */
  showSidebarButton: true,
  /** 是否在工作区根目录自动创建 .dsh-chat-sync-ignore（不存在时才创建） */
  createWorkspaceIgnoreFile: true,
  extraIgnore: [],
  /** 从旧插件的 dsh-sync.json 继承的连接类字段（只读，不会写回那个文件） */
  inheritLegacyConfig: true,
};

/** 旧插件配置里可以被继承的字段（只读） */
export const LEGACY_CONFIG_KEYS = [
  'remote', 'branch', 'proxy', 'gitUserName', 'gitUserEmail', 'repoName',
  'repoOwner', 'repoDescription', 'workspaceBranchPrefix', 'autoRepo',
  'extraIgnore', 'workspaceExtraIgnore',
];

/** 主仓库 .gitignore：只排除「每台机器各自的状态 / 可再生依赖 / 密钥」 */
export const BUILTIN_IGNORE = [
  '# ===== dsh-chat-sync 自动生成（可手工修改；删除后将于下次操作时重建）=====',
  '',
  '# 机器本地状态 —— 各机器不同，无需同步',
  '.anonymous-user-id',
  '.dshw-size.json',
  '.dshw-usage.json',
  '',
  '# 可再生状态 —— 每次运行均会重写，同步只会产生冲突',
  'cache/',
  'logs/',
  'profiles/web/.dsh-market/',
  'profiles/desktop/.dsh-market/',
  'profiles/desktop/.plugin-manager/',
  '**/*.log',
  '',
  '# 密钥 —— 不上传（跨机器密钥请使用环境变量）',
  '.credentials.yaml',
  '',
  '# 会话投影缓存目录参与同步（标题 / cwd 用于还原「工作区 ↔ 会话」归属）；',
  '# 仅排除同级聚合文件，目录本身保留',
  'storages/session_projcache.json',
  '',
  '# 依赖目录 / pnpm 存储 —— 新机器需各自安装',
  '**/node_modules/',
  '.pnpm-store/',
  '',
  '# profile 清单 / 锁文件 / 组合结果 —— 含本机绝对路径（link: /home/xxx/...），',
  '# 同步过去会让对方的插件依赖指向不存在的目录，反而装不上插件',
  'profiles/*/package.json',
  'profiles/*/pnpm-lock.yaml',
  'profiles/*/pnpm-workspace.yaml',
  '# 启动时按各层补丁重新组合生成，同步没有意义',
  'profiles/*/cordis.yml',
  '',
  '# 同步引擎自身状态',
  '.chat-sync/',
  '.dsh-sync.state.json',
  '.dsh-sync.process.lock',
  '',
  '# 工作区路径覆盖（「换位置」为本机专属设置）',
  'storages/workspace-local-paths.json',
  '',
  '# 工作区影子仓库（独立仓库，不与主仓库混同）',
  'workspace-repos/',
  '**/session.lock',
  'storages/*.bak-*',
  'sessions-archive-*/',
];

/** 迁移过来的 .gitignore 里必须存在的排除项：同步引擎自己的状态目录 */
export const REQUIRED_IGNORE = [
  '.chat-sync/',
  'workspace-repos/',
  // profile 清单含本机绝对路径：同步过去会让对方的插件解析指向不存在的目录
  'profiles/*/package.json',
  'profiles/*/pnpm-lock.yaml',
  'profiles/*/pnpm-workspace.yaml',
  'profiles/*/cordis.yml',
];

/** 曾经被跟踪、但属于"机器本地"的路径：要主动从索引里移出（本地文件保留） */
export const MACHINE_LOCAL_TRACKED = [
  '.credentials.yaml', '.dshw-usage.json', '.dshw-size.json', '.anonymous-user-id',
  '.pnpm-store', 'storages/workspace-local-paths.json', 'cache', 'logs',
  'profiles/*/.dsh-market', 'profiles/*/.plugin-manager',
  // profile 清单 / 锁文件 / 组合结果含本机绝对路径（link:），不能跨机器同步。
  // 用通配符而不是写死 web/desktop —— profile 名是任意的。
  'profiles/*/package.json', 'profiles/*/pnpm-lock.yaml',
  'profiles/*/pnpm-workspace.yaml', 'profiles/*/cordis.yml',
  '.chat-sync', 'workspace-repos',
];

/** 工作区里用户自己编辑的忽略规则文件名（第一个是新建时用的） */
export const WORKSPACE_IGNORE_NAMES = ['.dsh-chat-sync-ignore', '.dsh-sync-ignore'];

/** 新建忽略文件时写进去的说明（用户随时可以改） */
export const WORKSPACE_IGNORE_TEMPLATE = [
  '# dsh-chat-sync：此工作区在本机的同步忽略规则（每行一条，gitignore 语法）',
  '#',
  '# 本文件不参与同步，属于本机专属设置，各机器可不同。',
  '# 规则同时作用于推送与取回两个方向。',
  '#',
  '# 示例：',
  '#   dist/            整个目录不同步',
  '#   *.log            所有 .log 文件不同步',
  '#   notes/secret.md  单个文件不同步',
  '#   !keep.log        例外：仍参与同步（须置于忽略规则之后）',
  '#',
  '# 说明：项目自身的 .gitignore 已直接生效（git 会读取工作树中的 .gitignore）；',
  '#       本文件用于声明「本机不同步、但项目仍需保留」的内容。',
  '',
].join('\n');
