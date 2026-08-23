// 应用入口：创建 Vue 实例并挂载到 #app 节点
// （api / storage / useTimer / date 均由 App.vue 按需引入）
import { createApp } from 'vue'
import App from './App.vue'
import './styles/main.css'

createApp(App).mount('#app')
