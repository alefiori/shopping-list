(() => {
  "use strict";

  const SUPABASE_URL = "https://lztyljzjwsylgbmirevy.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_6F8KVES5mqKgcxigQQUqfA_8TULhK7D";

  // Only the device unlock passcode is cached locally so you enter it once per device.
  // Shopping list items are stored exclusively in the remote PostgreSQL database.
  const PASSCODE_STORAGE_KEY = "shopping-list-passcode-v1";
  const LEGACY_ITEMS_KEY = "shopping-list-items-v1";
  const AUTO_SYNC_INTERVAL_MS = 15000;

  // Clean up legacy browser-only items if present from an earlier version
  try {
    window.localStorage.removeItem(LEGACY_ITEMS_KEY);
  } catch (_) {
    // Ignore storage restriction errors
  }

  const authView = document.getElementById("auth-view");
  const authForm = document.getElementById("auth-form");
  const passcodeInput = document.getElementById("passcode-input");
  const togglePasscodeVisibility = document.getElementById("toggle-passcode-visibility");
  const unlockButton = document.getElementById("unlock-button");
  const authError = document.getElementById("auth-error");

  const listView = document.getElementById("list-view");
  const toolbarActions = document.getElementById("toolbar-actions");
  const syncStatus = document.getElementById("sync-status");
  const syncButton = document.getElementById("sync-button");
  const lockButton = document.getElementById("lock-button");
  const errorBanner = document.getElementById("error-banner");

  const togglePasscodePanelButton = document.getElementById("toggle-passcode-panel");
  const changeCodePanel = document.getElementById("change-code-panel");
  const cancelChangeCodeButton = document.getElementById("cancel-change-code");
  const changeCodeForm = document.getElementById("change-code-form");
  const newPasscodeInput = document.getElementById("new-passcode-input");
  const changeCodeFeedback = document.getElementById("change-code-feedback");
  const saveCodeButton = document.getElementById("save-code-button");

  const addForm = document.getElementById("add-form");
  const itemInput = document.getElementById("item-input");
  const addButton = document.getElementById("add-button");
  const loadingState = document.getElementById("loading-state");
  const emptyState = document.getElementById("empty-state");
  const statusSummary = document.getElementById("status-summary");
  const toBuySection = document.getElementById("to-buy-section");
  const toBuyList = document.getElementById("to-buy-list");
  const toBuyCount = document.getElementById("to-buy-count");
  const purchasedSection = document.getElementById("purchased-section");
  const purchasedList = document.getElementById("purchased-list");
  const purchasedCount = document.getElementById("purchased-count");

  let activePasscode = readSavedPasscode();
  let items = [];
  let hasLoadedItems = false;
  let pendingMutations = 0;
  let syncInFlight = false;

  function readSavedPasscode() {
    try {
      return window.localStorage.getItem(PASSCODE_STORAGE_KEY) || "";
    } catch (_) {
      return "";
    }
  }

  function persistPasscode(code) {
    try {
      if (code) {
        window.localStorage.setItem(PASSCODE_STORAGE_KEY, code);
      } else {
        window.localStorage.removeItem(PASSCODE_STORAGE_KEY);
      }
    } catch (_) {
      // Ignore private-mode storage errors; session still works in memory
    }
  }

  async function callRpc(functionName, params) {
    const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${functionName}`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_PUBLISHABLE_KEY,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(params)
    });

    let payload = null;
    const text = await response.text();
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch (_) {
        payload = text;
      }
    }

    if (!response.ok) {
      const err = new Error(
        (payload && typeof payload === "object" && payload.message) ||
          `Database request failed (HTTP ${response.status})`
      );
      err.status = response.status;
      err.code = payload && typeof payload === "object" ? payload.code : null;
      throw err;
    }

    return payload;
  }

  function isInvalidPasscodeError(error) {
    return (
      error &&
      (error.code === "28000" ||
        error.status === 401 ||
        error.status === 403 ||
        /invalid passcode/i.test(String(error.message)))
    );
  }

  function showErrorBanner(message) {
    if (!message) {
      errorBanner.hidden = true;
      errorBanner.textContent = "";
      return;
    }
    errorBanner.textContent = message;
    errorBanner.hidden = false;
  }

  function showLockedState(errorMessage = "") {
    activePasscode = "";
    hasLoadedItems = false;
    items = [];
    persistPasscode("");

    listView.hidden = true;
    toolbarActions.hidden = true;
    statusSummary.hidden = true;
    changeCodePanel.hidden = true;
    showErrorBanner("");

    authView.hidden = false;
    syncStatus.textContent = "Protected shared shopping list";

    if (errorMessage) {
      authError.textContent = errorMessage;
      authError.hidden = false;
    } else {
      authError.textContent = "";
      authError.hidden = true;
    }
  }

  function showUnlockedShell() {
    authView.hidden = true;
    authError.hidden = true;
    listView.hidden = false;
    toolbarActions.hidden = false;
    statusSummary.hidden = false;
  }

  function createItemElement(item) {
    const li = document.createElement("li");
    li.className = item.purchased ? "item-row is-purchased" : "item-row";
    li.dataset.id = item.id;

    const label = document.createElement("label");
    label.className = "item-label";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "item-checkbox";
    checkbox.checked = item.purchased;
    checkbox.setAttribute(
      "aria-label",
      item.purchased
        ? `Move "${item.name}" back to to-buy list`
        : `Mark "${item.name}" as purchased`
    );
    checkbox.addEventListener("change", () => {
      toggleItem(item.id, checkbox.checked);
    });

    const nameSpan = document.createElement("span");
    nameSpan.className = "item-name";
    nameSpan.textContent = item.name;

    label.appendChild(checkbox);
    label.appendChild(nameSpan);

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "delete-button";
    deleteButton.textContent = "Delete";
    deleteButton.setAttribute("aria-label", `Delete "${item.name}"`);
    deleteButton.addEventListener("click", () => {
      deleteItem(item.id);
    });

    li.appendChild(label);
    li.appendChild(deleteButton);
    return li;
  }

  function render() {
    if (!hasLoadedItems) {
      loadingState.hidden = false;
      emptyState.hidden = true;
      toBuySection.hidden = true;
      purchasedSection.hidden = true;
      statusSummary.textContent = "Syncing...";
      return;
    }

    loadingState.hidden = true;

    const toBuyItems = items.filter((item) => !item.purchased);
    const purchasedItems = items.filter((item) => item.purchased);

    toBuyList.replaceChildren(...toBuyItems.map(createItemElement));
    purchasedList.replaceChildren(...purchasedItems.map(createItemElement));

    toBuyCount.textContent = String(toBuyItems.length);
    purchasedCount.textContent = String(purchasedItems.length);

    if (items.length === 0) {
      emptyState.hidden = false;
      toBuySection.hidden = true;
      purchasedSection.hidden = true;
      statusSummary.textContent = "Empty list";
      return;
    }

    emptyState.hidden = true;
    toBuySection.hidden = toBuyItems.length === 0;
    purchasedSection.hidden = purchasedItems.length === 0;

    if (toBuyItems.length === 0) {
      statusSummary.textContent = "All purchased";
    } else {
      statusSummary.textContent = `${toBuyItems.length} to buy`;
    }
  }

  async function fetchItemsFromDb({ silent = false } = {}) {
    if (!activePasscode || syncInFlight || pendingMutations > 0) {
      return false;
    }

    syncInFlight = true;
    if (!silent) {
      syncStatus.textContent = "Syncing with database...";
    }

    try {
      const rows = await callRpc("shopping_list_get_items", {
        p_passcode: activePasscode
      });

      if (pendingMutations === 0) {
        items = Array.isArray(rows)
          ? rows.map((row) => ({
              id: row.id,
              name: row.name,
              purchased: Boolean(row.purchased)
            }))
          : [];
        hasLoadedItems = true;
        render();
      }

      showErrorBanner("");
      syncStatus.textContent = "Synced across your devices";
      return true;
    } catch (error) {
      if (isInvalidPasscodeError(error)) {
        showLockedState("Incorrect or expired passcode. Please enter the current passcode.");
        return false;
      }
      showErrorBanner("Could not reach the database. Check your connection and tap Sync.");
      syncStatus.textContent = "Offline — unable to sync";
      return false;
    } finally {
      syncInFlight = false;
    }
  }

  async function unlockWithPasscode(rawCode) {
    const cleaned = rawCode.trim();
    if (!cleaned) {
      authError.textContent = "Please enter the shared passcode.";
      authError.hidden = false;
      return;
    }

    unlockButton.disabled = true;
    unlockButton.textContent = "Unlocking...";
    authError.hidden = true;

    try {
      const rows = await callRpc("shopping_list_get_items", {
        p_passcode: cleaned
      });

      activePasscode = cleaned;
      persistPasscode(cleaned);
      passcodeInput.value = "";

      items = Array.isArray(rows)
        ? rows.map((row) => ({
            id: row.id,
            name: row.name,
            purchased: Boolean(row.purchased)
          }))
        : [];
      hasLoadedItems = true;

      showUnlockedShell();
      showErrorBanner("");
      syncStatus.textContent = "Synced across your devices";
      render();
    } catch (error) {
      if (isInvalidPasscodeError(error)) {
        authError.textContent = "Incorrect passcode. Please try again.";
      } else {
        authError.textContent = "Could not connect to the database. Please try again.";
      }
      authError.hidden = false;
    } finally {
      unlockButton.disabled = false;
      unlockButton.textContent = "Unlock List";
    }
  }

  async function addItem(rawValue) {
    const trimmed = rawValue.trim();
    if (!trimmed) {
      itemInput.value = "";
      return;
    }

    itemInput.value = "";
    addButton.disabled = true;
    pendingMutations += 1;
    syncStatus.textContent = "Saving...";

    try {
      const inserted = await callRpc("shopping_list_add_item", {
        p_passcode: activePasscode,
        p_name: trimmed
      });

      const created = Array.isArray(inserted) ? inserted[0] : inserted;
      if (created && created.id) {
        items.push({
          id: created.id,
          name: created.name,
          purchased: Boolean(created.purchased)
        });
        render();
      } else {
        await fetchItemsFromDb({ silent: true });
      }

      showErrorBanner("");
      syncStatus.textContent = "Synced across your devices";
    } catch (error) {
      itemInput.value = trimmed;
      if (isInvalidPasscodeError(error)) {
        showLockedState("Session locked because the passcode changed.");
        return;
      }
      showErrorBanner("Could not add item to the database. Please try again.");
      syncStatus.textContent = "Save failed";
    } finally {
      pendingMutations -= 1;
      addButton.disabled = false;
    }
  }

  async function toggleItem(id, purchased) {
    const target = items.find((item) => item.id === id);
    if (!target) {
      return;
    }

    const previous = target.purchased;
    target.purchased = purchased;
    render();

    pendingMutations += 1;
    syncStatus.textContent = "Saving...";

    try {
      await callRpc("shopping_list_set_purchased", {
        p_passcode: activePasscode,
        p_id: id,
        p_purchased: purchased
      });
      showErrorBanner("");
      syncStatus.textContent = "Synced across your devices";
    } catch (error) {
      target.purchased = previous;
      render();
      if (isInvalidPasscodeError(error)) {
        showLockedState("Session locked because the passcode changed.");
        return;
      }
      showErrorBanner("Could not update item in the database. Please try again.");
      syncStatus.textContent = "Save failed";
    } finally {
      pendingMutations -= 1;
    }
  }

  async function deleteItem(id) {
    const index = items.findIndex((item) => item.id === id);
    if (index === -1) {
      return;
    }

    const [removed] = items.splice(index, 1);
    render();

    pendingMutations += 1;
    syncStatus.textContent = "Saving...";

    try {
      await callRpc("shopping_list_delete_item", {
        p_passcode: activePasscode,
        p_id: id
      });
      showErrorBanner("");
      syncStatus.textContent = "Synced across your devices";
    } catch (error) {
      items.splice(index, 0, removed);
      render();
      if (isInvalidPasscodeError(error)) {
        showLockedState("Session locked because the passcode changed.");
        return;
      }
      showErrorBanner("Could not delete item from the database. Please try again.");
      syncStatus.textContent = "Save failed";
    } finally {
      pendingMutations -= 1;
    }
  }

  // Event listeners: Passcode Unlock
  togglePasscodeVisibility.addEventListener("click", () => {
    const isHidden = passcodeInput.type === "password";
    passcodeInput.type = isHidden ? "text" : "password";
    togglePasscodeVisibility.textContent = isHidden ? "Hide" : "Show";
  });

  passcodeInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      unlockWithPasscode(passcodeInput.value);
    }
  });

  authForm.addEventListener("submit", (event) => {
    event.preventDefault();
    unlockWithPasscode(passcodeInput.value);
  });

  // Event listeners: Toolbar Actions
  syncButton.addEventListener("click", () => {
    fetchItemsFromDb({ silent: false });
  });

  lockButton.addEventListener("click", () => {
    showLockedState("");
  });

  togglePasscodePanelButton.addEventListener("click", () => {
    const willOpen = changeCodePanel.hidden;
    changeCodePanel.hidden = !willOpen;
    changeCodeFeedback.hidden = true;
    if (willOpen) {
      newPasscodeInput.focus();
    }
  });

  cancelChangeCodeButton.addEventListener("click", () => {
    changeCodePanel.hidden = true;
    changeCodeFeedback.hidden = true;
    newPasscodeInput.value = "";
  });

  changeCodeForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const nextCode = newPasscodeInput.value.trim();
    if (nextCode.length < 4) {
      changeCodeFeedback.textContent = "Passcode must be at least 4 characters.";
      changeCodeFeedback.className = "form-feedback is-error";
      changeCodeFeedback.hidden = false;
      return;
    }

    saveCodeButton.disabled = true;
    changeCodeFeedback.hidden = true;

    try {
      await callRpc("shopping_list_change_passcode", {
        p_current_passcode: activePasscode,
        p_new_passcode: nextCode
      });
      activePasscode = nextCode;
      persistPasscode(nextCode);
      newPasscodeInput.value = "";
      changeCodeFeedback.textContent = "Passcode updated! Use this code on your other devices.";
      changeCodeFeedback.className = "form-feedback";
      changeCodeFeedback.hidden = false;
    } catch (error) {
      changeCodeFeedback.textContent = error.message || "Could not update passcode.";
      changeCodeFeedback.className = "form-feedback is-error";
      changeCodeFeedback.hidden = false;
    } finally {
      saveCodeButton.disabled = false;
    }
  });

  // Event listeners: Add Item
  itemInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      addItem(itemInput.value);
    }
  });

  addForm.addEventListener("submit", (event) => {
    event.preventDefault();
    addItem(itemInput.value);
  });

  // Multi-device auto-sync when switching back to the app or keeping it open
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && activePasscode) {
      fetchItemsFromDb({ silent: true });
    }
  });

  window.addEventListener("focus", () => {
    if (activePasscode) {
      fetchItemsFromDb({ silent: true });
    }
  });

  window.setInterval(() => {
    if (document.visibilityState === "visible" && activePasscode) {
      fetchItemsFromDb({ silent: true });
    }
  }, AUTO_SYNC_INTERVAL_MS);

  // Startup
  if (activePasscode) {
    showUnlockedShell();
    render();
    fetchItemsFromDb({ silent: false });
  } else {
    showLockedState("");
  }
})();
