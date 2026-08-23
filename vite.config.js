// Vite 构建配置
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 使用 Vue 单文件组件插件，支持 .vue 文件的编译
export default defineConfig({
  plugins: [vue()],
})
