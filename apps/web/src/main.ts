import { mount } from "svelte";
import "./app.scss";
import App from "./App.svelte";

const target = document.getElementById("app");
if (!target) throw new Error("Missing #app root");
mount(App, { target });
