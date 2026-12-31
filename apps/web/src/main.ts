import { mount } from "svelte";
import "./app.scss";
import { initTheme } from "./lib/theme.svelte";
import App from "./App.svelte";

initTheme();
const target = document.getElementById("app");
if (!target) throw new Error("Missing #app root");
mount(App, { target });
