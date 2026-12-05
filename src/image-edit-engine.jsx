function psImageEdit(q, doc) {
    function historyInfo() {
        var reference = new ActionReference(); reference.putEnumerated(psID('historyState'), psID('ordinal'), psID('targetEnum'));
        var descriptor = executeActionGet(reference);
        return { id: descriptor.getInteger(psID('ID')), index: descriptor.getInteger(psID('itemIndex')), count: descriptor.getInteger(psID('count')) };
    }
    function pathTo(layers, id, prefix) {
        for (var i = 0; i < layers.length; i++) {
            var indices = prefix.concat([i]);
            if (layers[i].id === id) return indices;
            if (layers[i].typename === 'LayerSet') { var nested = pathTo(layers[i].layers, id, indices); if (nested) return nested; }
        }
        return null;
    }
    function isolate(copy, indices) {
        var collection = copy.layers;
        for (var level = 0; level < indices.length; level++) {
            for (var i = 0; i < collection.length; i++) collection[i].visible = i === indices[level];
            if (level < indices.length - 1) collection = collection[indices[level]].layers;
        }
    }
    function png(target, filename) { var options = new PNGSaveOptions(); options.compression = 6; target.saveAs(new File(filename), options, true, Extension.LOWERCASE); }
    function srgb(copy) { if (copy.mode !== DocumentMode.RGB) copy.changeMode(ChangeMode.RGB); copy.bitsPerChannel = BitsPerChannelType.EIGHT; copy.convertProfile('sRGB IEC61966-2.1', Intent.RELATIVECOLORIMETRIC, true, false); }
    if (q.command === 'ai_prepare') {
        var copy = null, maskDoc = null, prior = app.activeDocument, captureChannel = null, originalHistory = doc.activeHistoryState, sourceHistory = historyInfo();
        var bounds = q.bounds_px || [0, 0, doc.width.as('px'), doc.height.as('px')];
        if (q.scope === 'selection') {
            var s; try { s = doc.selection.bounds; } catch (e) { throw new Error('selection_required'); }
            var padding = q.context_padding_px || 0;
            bounds = [Math.max(0, Math.floor(s[0].as('px') - padding)), Math.max(0, Math.floor(s[1].as('px') - padding)), Math.min(doc.width.as('px'), Math.ceil(s[2].as('px') + padding)), Math.min(doc.height.as('px'), Math.ceil(s[3].as('px') + padding))];
            // Creating a temporary alpha channel is a native selection export.
            // Do not invalidate an existing redo branch to capture it.
            if (sourceHistory.index < sourceHistory.count) throw new Error('source_has_redo_history: prepare from a working copy to preserve the redo branch');
        }
        if (bounds[0] < 0 || bounds[1] < 0 || bounds[2] > doc.width.as('px') || bounds[3] > doc.height.as('px') || bounds[2] <= bounds[0] || bounds[3] <= bounds[1]) throw new Error('invalid_image_edit_bounds');
        var indices = q.scope === 'layer' ? pathTo(doc.layers, q.layer_id, []) : null;
        if (q.scope === 'layer' && !indices) throw new Error('layer_not_found');
        try {
            var captureName = '__PSMCP_AI_SELECTION_' + new Date().getTime();
            if (q.scope === 'selection') { captureChannel = doc.channels.add(); captureChannel.name = captureName; doc.selection.store(captureChannel); }
            copy = doc.duplicate('__PSMCP_AI_INPUT__', false);
            if (captureChannel) { app.activeDocument = doc; doc.activeHistoryState = originalHistory; captureChannel = null; app.activeDocument = copy; }
            if (indices) isolate(copy, indices);
            copy.bitsPerChannel = BitsPerChannelType.EIGHT;
            if (q.scope === 'selection') {
                var alpha = copy.channels.getByName(captureName);
                maskDoc = app.documents.add(doc.width, doc.height, doc.resolution, '__PSMCP_AI_MASK__', NewDocumentMode.GRAYSCALE, DocumentFill.WHITE);
                app.activeDocument = copy;
                var transferred = alpha.duplicate(maskDoc); app.activeDocument = maskDoc;
                maskDoc.activeChannels = maskDoc.componentChannels; maskDoc.selection.selectAll(); maskDoc.selection.fill(psColor([0, 0, 0])); maskDoc.selection.deselect();
                maskDoc.selection.load(transferred); maskDoc.selection.fill(psColor([255, 255, 255])); maskDoc.selection.deselect(); transferred.remove();
                maskDoc.bitsPerChannel = BitsPerChannelType.EIGHT; png(maskDoc, q.mask_path);
                maskDoc.close(SaveOptions.DONOTSAVECHANGES); maskDoc = null;
                app.activeDocument = copy; copy.activeChannels = copy.componentChannels; alpha.remove();
            }
            copy.selection.deselect();
            copy.crop([UnitValue(bounds[0], 'px'), UnitValue(bounds[1], 'px'), UnitValue(bounds[2], 'px'), UnitValue(bounds[3], 'px')]);
            srgb(copy); png(copy, q.path);
            return { document_id: doc.id, layer_id: q.layer_id || null, scope: q.scope, bounds_px: bounds, canvas_px: [doc.width.as('px'), doc.height.as('px')], resolution_ppi: doc.resolution, source_history_id: sourceHistory.id, width_px: copy.width.as('px'), height_px: copy.height.as('px'), mask_path: q.scope === 'selection' ? q.mask_path : null };
        } finally {
            if (maskDoc) maskDoc.close(SaveOptions.DONOTSAVECHANGES);
            if (copy) copy.close(SaveOptions.DONOTSAVECHANGES);
            if (captureChannel) { try { app.activeDocument = doc; doc.activeHistoryState = originalHistory; } catch (e) { try { captureChannel.remove(); } catch (e2) {} } }
            try { app.activeDocument = prior; } catch (e) {}
        }
    }
    if (q.command === 'ai_import') {
        var maskSource = null, selectionBackup = null;
        try {
            try { doc.selection.bounds; selectionBackup = doc.channels.add(); selectionBackup.name = '__AI_PREVIOUS_SELECTION__'; doc.selection.store(selectionBackup); } catch (e) {}
            doc.activeChannels = doc.componentChannels; doc.selection.deselect();
            var group = doc.layerSets.add(); group.name = q.name; group.blendMode = BlendMode.PASSTHROUGH;
            doc.activeLayer = group;
            executeAction(psID('placeEvent'), psDescriptor({ 'null': { $type: 'alias', path: q.path } }), DialogModes.NO);
            var placed = doc.activeLayer;
            if (placed.parent.typename !== 'LayerSet' || placed.parent.id !== group.id) placed.move(group, ElementPlacement.INSIDE);
            placed.name = 'Generated result - source preserved';
            function frame() {
                var desc = psNativeGet('layer', placed.id).getObjectValue(psID('smartObjectMore'));
                var coordinates = desc.getList(psID('transform')), xs = [], ys = [];
                for (var i = 0; i < 8; i += 2) { xs.push(coordinates.getDouble(i)); ys.push(coordinates.getDouble(i + 1)); }
                return [Math.min.apply(null, xs), Math.min.apply(null, ys), Math.max.apply(null, xs), Math.max.apply(null, ys)];
            }
            var target = q.bounds_px, current = frame(), desiredWidth = target[2] - target[0], desiredHeight = target[3] - target[1];
            var sx = desiredWidth / (current[2] - current[0]), sy = desiredHeight / (current[3] - current[1]);
            var ratioDifference = Math.abs(sx / sy - 1);
            if (q.fit_mode === 'exact' && ratioDifference > 0.01) throw new Error('result_aspect_ratio_mismatch: choose contain or cover explicitly');
            if (q.fit_mode !== 'stretch') sx = sy = q.fit_mode === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
            placed.resize(sx * 100, sy * 100, AnchorPosition.MIDDLECENTER);
            current = frame();
            placed.translate(UnitValue(target[0] + (desiredWidth - (current[2] - current[0])) / 2 - current[0], 'px'), UnitValue(target[1] + (desiredHeight - (current[3] - current[1])) / 2 - current[1], 'px'));
            if (q.mask_path) {
                maskSource = app.open(new File(q.mask_path));
                if (maskSource.width.as('px') !== doc.width.as('px') || maskSource.height.as('px') !== doc.height.as('px')) throw new Error('mask_canvas_mismatch');
                var maskChannel = maskSource.channels[0].duplicate(doc);
                app.activeDocument = doc; doc.activeChannels = doc.componentChannels;
                doc.selection.load(maskChannel); maskChannel.remove();
            } else doc.selection.select([[target[0], target[1]], [target[2], target[1]], [target[2], target[3]], [target[0], target[3]]]);
            psSelectLayer(doc, placed.id);
            executeAction(psID('char:Mk  '), psDescriptor({ 'char:Nw  ': { $type: 'class', value: 'char:Chnl' }, 'char:At  ': { $type: 'reference', items: [{ form: 'enumerated', 'class': 'char:Chnl', 'enum': 'char:Chnl', value: 'char:Msk ' }] }, 'char:Usng': { $type: 'enum', 'enum': 'char:UsrM', value: 'char:RvlS' } }), DialogModes.NO);
            doc.selection.deselect(); doc.activeChannels = doc.componentChannels;
            return { group_id: group.id, layer: psLayerInfo(placed, false), bounds_px: target, fit_mode: q.fit_mode, source_preserved: true, selection_mask_applied: Boolean(q.mask_path) };
        } finally {
            if (maskSource) maskSource.close(SaveOptions.DONOTSAVECHANGES);
            app.activeDocument = doc;
            if (selectionBackup) { doc.selection.load(selectionBackup); selectionBackup.remove(); }
        }
    }
    throw new Error('Unknown image-edit command');
}
