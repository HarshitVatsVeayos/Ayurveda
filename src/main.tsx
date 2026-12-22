import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";
// Mount the dashboard here. The independent study form has its own HTML entry point and
// never needs this component tree.
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// Theme overrides follow the base styles in the cascade.
import "./veayos.css";
