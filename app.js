(function () {
  var roleViews = {
    admin: ['dashboard', 'materials', 'suppliers', 'locations', 'receiving', 'putaway', 'issuing', 'stock', 'movement', 'opname', 'reports'],
    receiving: ['dashboard', 'qc', 'stock', 'movement']
  };
  var appModules = [
    window.WMS.dashboardModule,
    window.WMS.materialsModule,
    window.WMS.suppliersModule,
    window.WMS.locationsModule,
    window.WMS.qcModule,
    window.WMS.putawayModule,
    window.WMS.receivingModule,
    window.WMS.issuingModule,
    window.WMS.stockModule,
    window.WMS.movementModule,
    window.WMS.opnameModule,
    window.WMS.reportsModule
  ].filter(Boolean);

  function updateHeader() {
    var title = document.getElementById('pageTitle');
    var activeView = document.querySelector('.nav-btn.active');
    if (title && activeView) {
      var icon = activeView.querySelector('.nav-icon');
      title.textContent = activeView.textContent.replace(icon ? icon.textContent : '', '').trim();
    }
  }

  function canAccessView(view) {
    var allowedViews = roleViews[window.WMS.currentRole];
    return !allowedViews || allowedViews.indexOf(view) !== -1;
  }

  function applyRoleAccess() {
    var navButtons = Array.prototype.slice.call(document.querySelectorAll('.nav-btn'));
    var viewSections = Array.prototype.slice.call(document.querySelectorAll('.view'));
    navButtons.forEach(function (button) {
      button.classList.toggle('role-hidden', !canAccessView(button.getAttribute('data-view')));
    });
    viewSections.forEach(function (section) {
      section.classList.toggle('role-hidden', !canAccessView(section.id.replace(/-view$/, '')));
    });
    document.querySelectorAll('[data-go-view]').forEach(function (button) {
      button.classList.toggle('role-hidden', !canAccessView(button.getAttribute('data-go-view')));
    });
    document.querySelectorAll('.nav-caption').forEach(function (caption) {
      var hasVisibleItem = false;
      var sibling = caption.nextElementSibling;
      while (sibling && !sibling.classList.contains('nav-caption')) {
        if (sibling.classList.contains('nav-btn') && !sibling.classList.contains('role-hidden')) {
          hasVisibleItem = true;
          break;
        }
        sibling = sibling.nextElementSibling;
      }
      caption.classList.toggle('role-hidden', !hasVisibleItem);
    });
    var activeButton = document.querySelector('.nav-btn.active');
    if (!activeButton || activeButton.classList.contains('role-hidden')) {
      var dashboardButton = document.querySelector('.nav-btn[data-view="dashboard"]');
      if (dashboardButton) openView('dashboard', dashboardButton);
    }
    var quickActions = document.querySelector('.quick-actions');
    if (quickActions) {
      quickActions.classList.toggle(
        'role-hidden',
        !quickActions.querySelector('[data-go-view]:not(.role-hidden)')
      );
    }
  }

  function bindViewSwitching() {
    var sidebar = document.querySelector('.sidebar');
    var mobileNavToggle = document.getElementById('mobileNavToggle');

    function closeMobileNav() {
      if (!sidebar || !mobileNavToggle) return;
      sidebar.classList.remove('nav-open');
      mobileNavToggle.setAttribute('aria-expanded', 'false');
    }

    function openView(selected, button) {
      if (!canAccessView(selected)) {
        window.WMS.notify('Role ini tidak memiliki akses ke menu tersebut.', 'error');
        return;
      }
      document.querySelectorAll('.nav-btn').forEach(function (item) {
        item.classList.toggle('active', item === button);
      });
      document.querySelectorAll('.view').forEach(function (view) {
        view.classList.toggle('active', view.id === selected + '-view');
      });
      updateHeader();
      closeMobileNav();
    }

    if (mobileNavToggle && sidebar) {
      mobileNavToggle.addEventListener('click', function () {
        var isOpen = sidebar.classList.toggle('nav-open');
        mobileNavToggle.setAttribute('aria-expanded', String(isOpen));
      });
    }

    document.querySelectorAll('.nav-btn').forEach(function (button) {
      button.addEventListener('click', function () {
        var selected = button.getAttribute('data-view');
        openView(selected, button);
      });
    });
    document.querySelectorAll('[data-go-view]').forEach(function (button) {
      button.addEventListener('click', function (event) {
        event.preventDefault();
        var selected = button.getAttribute('data-go-view');
        var navButton = document.querySelector('.nav-btn[data-view="' + selected + '"]');
        if (navButton) openView(selected, navButton);
      });
    });
  }

  function refreshAllModules() {
    appModules.forEach(function (module) {
      if (module && typeof module.render === 'function') {
        module.render();
      }
    });
  }

  function initialize() {
    window.WMS.ensureDb();
    bindViewSwitching();
    applyRoleAccess();
    updateHeader();

    appModules.forEach(function (module) {
      if (module && typeof module.init === 'function') {
        module.init();
      }
    });

    refreshAllModules();
    window.WMS.notify('WMS ready', 'success');
  }

  function commitDb(db, successMessage, onSuccess) {
    if (window.WMS.currentRole !== 'admin') {
      window.WMS.notify('Hanya Admin Gudang yang dapat menyimpan data operasional.', 'error');
      return Promise.resolve(false);
    }
    var lastUpdated = document.getElementById('lastUpdated');
    if (lastUpdated) lastUpdated.textContent = 'Menyimpan ke Supabase…';
    var saveOperation;
    try {
      saveOperation = window.WMS.saveDb(db);
    } catch (error) {
      if (lastUpdated) lastUpdated.textContent = 'Gagal sinkronisasi';
      window.WMS.notify('Gagal menyimpan data lokal: ' + error.message, 'error');
      return Promise.resolve(false);
    }
    return Promise.resolve(saveOperation).then(function () {
      if (lastUpdated) lastUpdated.textContent = 'Tersinkron ke Supabase';
      if (successMessage) window.WMS.notify(successMessage, 'success');
      try {
        if (typeof onSuccess === 'function') onSuccess();
        refreshAllModules();
      } catch (error) {
        console.error('Data saved but the interface could not be refreshed', error);
        window.WMS.notify('Data tersimpan, tetapi tampilan tidak berhasil diperbarui: ' + error.message, 'error');
      }
      return true;
    }, function (error) {
      if (lastUpdated) lastUpdated.textContent = 'Gagal sinkronisasi';
      var reloadOperation = typeof window.WMS.reloadRemoteDb === 'function'
        ? window.WMS.reloadRemoteDb()
        : Promise.resolve();
      return Promise.resolve(reloadOperation).then(function () {
        if (lastUpdated) lastUpdated.textContent = 'Tersinkron ke Supabase';
        window.WMS.notify('Perubahan tidak tersimpan: ' + error.message + ' Data cloud terbaru sudah dimuat ulang.', 'error');
        return false;
      }, function (reloadError) {
        window.WMS.notify(
          'Gagal menyimpan ke Supabase: ' + error.message + '. Pemulihan data cloud juga gagal: ' + reloadError.message,
          'error'
        );
        return false;
      });
    });
  }

  window.WMS.app = {
    init: initialize,
    refreshAllModules: refreshAllModules,
    commitDb: commitDb,
    canAccessView: canAccessView
  };
})();
