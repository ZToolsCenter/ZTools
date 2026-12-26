module.exports = {
  forbidden: [
    {
      name: 'shared-layer-boundary',
      severity: 'error',
      from: { path: '^src/shared/' },
      to: { path: '^src/(main|renderer)/' }
    },
    {
      name: 'main-core-layer-boundary',
      severity: 'error',
      from: { path: '^src/main/core/' },
      to: { path: '^src/main/appMain\\.[cm]?[jt]s$' }
    },
    {
      name: 'ui-layer-boundary',
      severity: 'error',
      from: { path: '^src/ui/' },
      to: { path: '^(src/(main|renderer)/|internal-plugins/)' }
    },
    {
      name: 'circular-dependency',
      severity: 'error',
      from: { path: '^src/' },
      to: { circular: true }
    }
  ],
  options: {
    includeOnly: '^(src|internal-plugins)/',
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.web.json' },
    tsPreCompilationDeps: true
  }
}
