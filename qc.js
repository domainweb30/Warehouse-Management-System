(function () {
  function renderOptions() {
    var db = window.WMS.getDb();
    if (!db) return;
    var select = document.getElementById('qcMaterial');
    if (!select) return;
    var selected = select.value;
    select.innerHTML = '';
    var placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Pilih material';
    select.appendChild(placeholder);
    (db.materials || []).forEach(function (material) {
      var option = document.createElement('option');
      option.value = material.id;
      option.textContent = (material.code ? material.code + ' — ' : '') + material.name;
      select.appendChild(option);
    });
    if ((db.materials || []).some(function (material) { return material.id === selected; })) select.value = selected;
  }

  function addCell(row, value) {
    var cell = document.createElement('td');
    cell.textContent = value;
    row.appendChild(cell);
  }

  function renderTable() {
    var db = window.WMS.getDb();
    if (!db) return;
    var tableBody = document.getElementById('qcTableBody');
    if (!tableBody) return;
    tableBody.innerHTML = '';
    (db.qc || []).slice(0, 10).forEach(function (record) {
      var material = window.WMS.getMaterialById(db.materials, record.materialId);
      var row = document.createElement('tr');
      [
        window.WMS.formatDate(record.createdAt),
        material ? material.name : '-',
        [record.supplier, record.purchaseOrder, record.deliveryNote].filter(Boolean).join(' / ') || '-',
        record.receivedQty === undefined ? '—' : window.WMS.formatQty(record.receivedQty),
        record.receivedQty === undefined
          ? '—'
          : window.WMS.formatQty(record.passedQty) + ' / ' +
            window.WMS.formatQty(record.holdQty) + ' / ' +
            window.WMS.formatQty(record.rejectedQty),
        record.status || '—',
        record.inspector || '-',
        record.remarks || '-'
      ].forEach(function (value) { addCell(row, value); });
      var actions = document.createElement('td');
      if (record.receivedQty !== undefined && window.WMS.currentRole === 'receiving') {
        var editButton = document.createElement('button');
        editButton.type = 'button';
        editButton.className = 'table-btn';
        editButton.dataset.action = 'edit-qc';
        editButton.dataset.id = record.id;
        editButton.textContent = 'Edit';
        actions.appendChild(editButton);
      } else {
        actions.textContent = '—';
      }
      row.appendChild(actions);
      tableBody.appendChild(row);
    });
    tableBody.querySelectorAll('[data-action="edit-qc"]').forEach(function (button) {
      button.addEventListener('click', function () {
        var record = (db.qc || []).find(function (item) { return item.id === button.dataset.id; });
        if (!record) return;
        document.getElementById('qcId').value = record.id;
        document.getElementById('qcMaterial').value = record.materialId;
        document.getElementById('qcSupplier').value = record.supplier || '';
        document.getElementById('qcPurchaseOrder').value = record.purchaseOrder || '';
        document.getElementById('qcDeliveryNote').value = record.deliveryNote || '';
        document.getElementById('qcReceivedQty').value = record.receivedQty;
        document.getElementById('qcPassedQty').value = record.passedQty;
        document.getElementById('qcHoldQty').value = record.holdQty;
        document.getElementById('qcRejectedQty').value = record.rejectedQty;
        document.getElementById('qcInspector').value = record.inspector || '';
        document.getElementById('qcRemarks').value = record.remarks || '';
        document.getElementById('qcFormHeading').textContent = 'Perbarui hasil pemeriksaan';
        document.getElementById('qcSaveButton').textContent = 'Simpan perubahan QC';
        document.getElementById('cancelQcEdit').classList.remove('hidden');
        document.getElementById('qcForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
  }

  function resetForm() {
    var form = document.getElementById('qcForm');
    form.reset();
    document.getElementById('qcId').value = '';
    document.getElementById('qcPassedQty').value = '0';
    document.getElementById('qcHoldQty').value = '0';
    document.getElementById('qcRejectedQty').value = '0';
    document.getElementById('qcFormHeading').textContent = 'Catat hasil pemeriksaan';
    document.getElementById('qcSaveButton').textContent = 'Simpan hasil QC';
    document.getElementById('cancelQcEdit').classList.add('hidden');
    renderOptions();
  }

  function bindForm() {
    var form = document.getElementById('qcForm');
    if (!form) return;

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (window.WMS.currentRole !== 'receiving') {
        window.WMS.notify('Hanya Receiving yang dapat mencatat atau mengubah hasil QC.', 'error');
        return;
      }
      var db = window.WMS.getDb();
      var materialId = document.getElementById('qcMaterial').value;
      var receivedQty = Number(document.getElementById('qcReceivedQty').value);
      var passedQty = Number(document.getElementById('qcPassedQty').value);
      var holdQty = Number(document.getElementById('qcHoldQty').value);
      var rejectedQty = Number(document.getElementById('qcRejectedQty').value);
      var inspector = document.getElementById('qcInspector').value.trim();
      var remarks = document.getElementById('qcRemarks').value.trim();

      if (!materialId || !window.WMS.getMaterialById(db.materials, materialId) ||
          !inspector || !Number.isFinite(receivedQty) || receivedQty <= 0 ||
          !Number.isFinite(passedQty) || passedQty < 0 ||
          !Number.isFinite(holdQty) || holdQty < 0 ||
          !Number.isFinite(rejectedQty) || rejectedQty < 0 ||
          Math.abs(passedQty + holdQty + rejectedQty - receivedQty) > 0.000001) {
        window.WMS.notify('Pastikan material dan inspector terisi serta total passed, hold, dan rejected sama dengan jumlah diterima.', 'error');
        return;
      }

      var existing = (db.qc || []).find(function (record) {
        return record.id === document.getElementById('qcId').value;
      });
      var record = {
        id: existing ? existing.id : window.WMS.makeId('qc'),
        materialId: materialId,
        supplier: document.getElementById('qcSupplier').value.trim(),
        purchaseOrder: document.getElementById('qcPurchaseOrder').value.trim(),
        deliveryNote: document.getElementById('qcDeliveryNote').value.trim(),
        receivedQty: receivedQty,
        passedQty: passedQty,
        holdQty: holdQty,
        rejectedQty: rejectedQty,
        inspector: inspector,
        remarks: remarks,
        createdAt: existing ? existing.createdAt : new Date().toISOString()
      };
      var saveButton = document.getElementById('qcSaveButton');
      saveButton.disabled = true;
      if (typeof window.WMS.saveQcRecord !== 'function') {
        saveButton.disabled = false;
        window.WMS.notify('Penyimpanan QC Supabase belum tersedia. Muat ulang aplikasi dan coba lagi.', 'error');
        return;
      }
      window.WMS.saveQcRecord(record).then(function (savedRecord) {
        var currentDb = window.WMS.getDb();
        var index = (currentDb.qc || []).findIndex(function (item) { return item.id === savedRecord.id; });
        if (index === -1) currentDb.qc.unshift(savedRecord);
        else currentDb.qc[index] = savedRecord;
        try {
          window.WMS.saveDb(currentDb, { skipRemote: true });
        } catch (error) {
          console.error('QC saved remotely but the local cache could not be updated', error);
          window.WMS.notify('QC tersimpan di Supabase, tetapi cache browser gagal diperbarui: ' + error.message, 'error');
        }
        resetForm();
        renderTable();
        window.WMS.notify('Hasil QC berhasil disimpan.', 'success');
      }).catch(function (error) {
        window.WMS.notify('Gagal menyimpan QC: ' + error.message, 'error');
      }).then(function () {
        saveButton.disabled = false;
      });
    });
    document.getElementById('cancelQcEdit').addEventListener('click', resetForm);
  }

  window.WMS.qcModule = {
    init: function () {
      renderOptions();
      renderTable();
      bindForm();
    },
    render: function () {
      renderOptions();
      renderTable();
    }
  };
})();
