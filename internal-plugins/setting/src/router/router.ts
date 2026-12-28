import { createRouter, createWebHashHistory } from 'vue-router'
import type { RouteRecord, RouteRecordRaw } from 'vue-router'
import { createSettingLifecycle } from './settingLifecycle'

/**
 * 侧边栏菜单分组标识
 */
export type MenuGroupKey = 'common' | 'extensions' | 'system'

/**
 * 菜单项
 */
interface IMenuItem {
  label: string
  icon: string
  group: MenuGroupKey
}

/**
 * 路由菜单项类型
 */
export type MenuRouterItemType = (RouteRecord | RouteRecordRaw) & {
  meta?: {
    menu?: IMenuItem
  }
}

const homeRoutes: MenuRouterItemType[] = [
  {
    path: '/',
    redirect: '/generalSetting'
  },
  // ==================== 常用 ====================
  {
    path: '/generalSetting',
    name: 'GeneralSetting',
    component: () => import('@/views/GeneralSetting/GeneralSetting.vue'),
    meta: {
      menu: {
        label: '通用设置',
        icon: 'settings',
        group: 'common'
      }
    }
  },
  {
    path: '/shortcuts',
    name: 'Shortcuts',
    component: () => import('@/views/ShortcutsSetting/ShortcutsSetting.vue'),
    meta: {
      menu: {
        label: '快捷键',
        icon: 'keyboard',
        group: 'common'
      }
    }
  },
  {
    path: '/allCommands',
    name: 'AllCommands',
    component: () => import('@/views/AllCommandsSetting/AllCommandsSetting.vue'),
    meta: {
      menu: {
        label: '所有指令',
        icon: 'list',
        group: 'common'
      }
    }
  },
  {
    path: '/localLaunch',
    name: 'LocalLaunch',
    component: () => import('@/views/LocalLaunchSetting/LocalLaunchSetting.vue'),
    meta: {
      menu: {
        label: '本地启动',
        icon: 'folder',
        group: 'common'
      }
    }
  },
  // ==================== 扩展与 AI ====================
  {
    path: '/plugins',
    name: 'Plugins',
    component: () => import('@/views/PluginsSetting/PluginsSetting.vue'),
    meta: {
      menu: {
        label: '已安装插件',
        icon: 'plugin',
        group: 'extensions'
      }
    }
  },
  {
    path: '/market',
    name: 'Market',
    component: () => import('@/views/PluginMarketSetting/PluginMarketSetting.vue'),
    meta: {
      menu: {
        label: '插件市场',
        icon: 'store',
        group: 'extensions'
      }
    }
  },
  {
    path: '/providers',
    name: 'Providers',
    component: () => import('@/views/ProvidersSetting/ProvidersSetting.vue'),
    meta: {
      menu: {
        label: '提供商',
        icon: 'brain',
        group: 'extensions'
      }
    }
  },
  {
    path: '/mcpService',
    name: 'McpService',
    component: () => import('@/views/McpServiceSetting/McpServiceSetting.vue'),
    meta: {
      menu: {
        label: 'MCP 服务',
        icon: 'mcp',
        group: 'extensions'
      }
    }
  },
  // ==================== 系统与数据 ====================
  {
    path: '/data',
    name: 'Data',
    component: () => import('@/views/DataSetting/DataSetting.vue'),
    meta: {
      menu: {
        label: '我的数据',
        icon: 'database',
        group: 'system'
      }
    }
  },
  {
    path: '/sync',
    name: 'Sync',
    component: () => import('@/views/SyncSetting/SyncSetting.vue'),
    meta: {
      menu: {
        label: '数据同步',
        icon: 'cloud',
        group: 'system'
      }
    }
  },
  {
    path: '/scheduledTasks',
    name: 'ScheduledTasks',
    component: () => import('@/views/ScheduledTasksSetting/ScheduledTasksSetting.vue'),
    meta: {
      menu: {
        label: '定时任务',
        icon: 'clock',
        group: 'system'
      }
    }
  },
  {
    path: '/permissions',
    name: 'Permissions',
    component: () => import('@/views/PermissionSetting/PermissionSetting.vue'),
    meta: {
      menu: {
        label: '高级权限',
        icon: 'ban',
        group: 'system'
      }
    }
  },
  {
    path: '/httpService',
    name: 'HttpService',
    component: () => import('@/views/HttpServiceSetting/HttpServiceSetting.vue'),
    meta: {
      menu: {
        label: 'HTTP 服务',
        icon: 'monitor',
        group: 'system'
      }
    }
  },
  {
    path: '/debug',
    name: 'Debug',
    component: () => import('@/views/DebugSetting/DebugSetting.vue'),
    meta: {
      menu: {
        label: '调试日志',
        icon: 'terminal',
        group: 'system'
      }
    }
  },
  {
    path: '/about',
    name: 'About',
    component: () => import('@/views/AboutSetting/AboutSetting.vue'),
    meta: {
      menu: {
        label: '关于',
        icon: 'info',
        group: 'system'
      }
    }
  },
  {
    path: '/account',
    name: 'Account',
    component: () => import('@/views/AccountSetting/AccountSetting.vue')
  },
  {
    path: '/notifications',
    name: 'Notifications',
    component: () => import('@/views/NotificationCenter/NotificationCenter.vue')
  },
  {
    path: '/pluginInstaller',
    name: 'PluginInstaller',
    component: () => import('@/views/PluginInstaller/PluginInstaller.vue')
  }
]

export const router = createRouter({
  history: createWebHashHistory(),
  routes: homeRoutes
})

// 缓存的视图保留菜单和路由，正文等本次进入的目标确定后再挂载。
export const { settingPageVisible, enterSetting, leaveSetting } = createSettingLifecycle(router)
