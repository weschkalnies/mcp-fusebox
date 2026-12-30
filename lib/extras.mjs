// MCPs for CAD, 3D printing and Linux that the GitHub MCP Registry lacks. Maintained by hand:
// for each entry the package on npm or PyPI was matched with the repository. Not a security review.
const stdio = { type: 'stdio' };
const pypi = (identifier, version, rest) => [{ registryType: 'pypi', identifier, version, transport: stdio, ...rest }];
const npm = (identifier, version, rest) => [{ registryType: 'npm', identifier, version, transport: stdio, ...rest }];
const arg = (value) => ({ type: 'positional', value });
const ask = (name, description) => ({ type: 'named', name, description, isRequired: true });

export const EXTRAS = [
  { repo: 'ahujasid/mcp-for-blender', title: 'Blender', category: 'cad', packages: pypi('mcp-for-blender', '2.7.1'),
    description: 'Model, texture and render in a running Blender. Needs its Blender add-on.' },
  { repo: 'neka-nat/freecad-mcp', title: 'FreeCAD', category: 'cad', packages: pypi('freecad-mcp', '0.1.35'),
    description: 'Build parametric parts in a running FreeCAD. Needs its FreeCAD add-on.' },
  { repo: 'RobertCoop/openscad-mcp', title: 'OpenSCAD', category: 'cad', packages: pypi('openscad-mcp', '0.6.1'),
    description: 'Write and render OpenSCAD models. Needs OpenSCAD.' },
  { repo: 'mixelpixx/KiCAD-MCP-Server', title: 'KiCad', category: 'cad', packages: [],
    description: 'Design schematics and circuit boards in KiCad. Installed by hand.' },
  { repo: 'DMontgomery40/bambu-printer-mcp', title: 'Bambu Lab printer', category: 'cad',
    packages: npm('bambu-printer-mcp', '1.1.148', { environmentVariables: [
      { name: 'PRINTER_HOST', description: 'IP address of the printer', isRequired: true },
      { name: 'BAMBU_MODEL', description: 'For example p2s, p1s or x1c', isRequired: true },
      { name: 'BAMBU_SERIAL', description: 'Serial number', isRequired: true },
      { name: 'BAMBU_TOKEN', description: 'LAN access code', isRequired: true, isSecret: true },
    ] }),
    description: 'Prepare, start and watch prints on a Bambu Lab printer in the local network.' },
  { repo: 'agent-sh/computer-use-linux', title: 'Computer Use Linux', category: 'system',
    packages: npm('@avifen/computer-use-linux', '0.7.78', { packageArguments: [arg('mcp')] }),
    description: 'See and operate windows on the Linux desktop, on Wayland and X11.' },
  { repo: 'isac322/agent-kwin', title: 'KWin (KDE Plasma)', category: 'system',
    packages: pypi('agent-kwin', '1.1.0', { packageArguments: [arg('mcp')] }),
    description: 'Operate and test apps on KDE Plasma 6 with Wayland, also in a separate virtual session.' },
  { repo: 'nihalxkumar/arch-mcp', title: 'Arch Linux', category: 'system', packages: pypi('arch-ops-server', '3.4.0'),
    description: 'Arch Wiki, AUR and pacman packages.' },
  { repo: 'classfang/ssh-mcp-server', title: 'SSH', category: 'system',
    packages: npm('@fangjunjie/ssh-mcp-server', '2.0.4', { packageArguments: [ask('--host', 'Server'), ask('--username', 'User name'), ask('--privateKey', 'Path of the private key')] }),
    description: 'Run commands and copy files on a server over SSH.' },
  { repo: 'openSUSE/systemd-mcp', title: 'systemd', category: 'system', packages: [],
    description: 'Inspect and control systemd services and read the journal. Installed by hand.' },
];

/** Stars and logos come from GitHub in a single request. Without them the entries still work. */
export async function loadExtras() {
  const repos = new Map();
  try {
    const q = EXTRAS.map((e) => `repo:${e.repo}`).join(' ');
    const res = await fetch(`https://api.github.com/search/repositories?per_page=100&q=${encodeURIComponent(q)}`, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });
    if (res.ok) for (const r of (await res.json()).items) repos.set(r.full_name.toLowerCase(), r);
  } catch { /* offline or rate limited */ }
  return EXTRAS.map(({ repo, category, ...e }) => {
    const r = repos.get(repo.toLowerCase());
    return {
      ...e, id: repo, extra: true, categories: [category], owner: repo.split('/')[0], stars: r?.stargazers_count ?? null,
      avatar: r?.owner.avatar_url?.startsWith('https://avatars.githubusercontent.com/') ? r.owner.avatar_url : null,
      link: `https://github.com/${repo}`, remotes: [],
    };
  });
}
