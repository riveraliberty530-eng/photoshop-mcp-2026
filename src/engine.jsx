// ES3 only: executed inside Photoshop's native ExtendScript runtime.
function psStringify(value) {
    function quote(text) {
        return '"' + String(text).replace(/[\\"\x00-\x1f\u2028\u2029]/g, function (character) {
            if (character === '"') return '\\"';
            if (character === '\\') return '\\\\';
            var hex = character.charCodeAt(0).toString(16);
            return '\\u' + ('0000' + hex).slice(-4);
        }) + '"';
    }
    if (value === null || value === undefined) return 'null';
    if (typeof value === 'string') return quote(value);
    if (typeof value === 'number') return isFinite(value) ? String(value) : 'null';
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    var entries = [], i;
    if (value instanceof Array) { for (i = 0; i < value.length; i++) entries.push(psStringify(value[i])); return '[' + entries.join(',') + ']'; }
    for (var key in value) if (value.hasOwnProperty(key) && typeof value[key] !== 'undefined' && typeof value[key] !== 'function') entries.push(quote(key) + ':' + psStringify(value[key]));
    return '{' + entries.join(',') + '}';
}
function psID(name) {
    if (typeof name === 'number') return name;
    return name.indexOf('char:') === 0 ? charIDToTypeID(name.substr(5)) : stringIDToTypeID(name);
}
function psName(id) {
    try { var s = typeIDToStringID(id); if (s) return s; } catch (e) {}
    try { return 'char:' + typeIDToCharID(id); } catch (e) { return String(id); }
}
function psReference(items) {
    var ref = new ActionReference();
    for (var i = 0; i < items.length; i++) {
        var x = items[i], c = psID(x['class']);
        if (x.form === 'identifier') ref.putIdentifier(c, x.value);
        else if (x.form === 'index') ref.putIndex(c, x.value);
        else if (x.form === 'name') ref.putName(c, x.value);
        else if (x.form === 'offset') ref.putOffset(c, x.value);
        else if (x.form === 'property') ref.putProperty(c, psID(x.value));
        else if (x.form === 'enumerated') ref.putEnumerated(c, psID(x['enum']), psID(x.value));
        else if (x.form === 'class') ref.putClass(c);
        else throw new Error('Unsupported reference form: ' + x.form);
    }
    return ref;
}
function psPut(container, key, value, list) {
    var args = list ? [] : [psID(key)], method;
    if (typeof value === 'boolean') { method = 'putBoolean'; args.push(value); }
    else if (typeof value === 'string') { method = 'putString'; args.push(value); }
    else if (typeof value === 'number') {
        method = Math.floor(value) === value && Math.abs(value) <= 2147483647 ? 'putInteger' : 'putDouble'; args.push(value);
    } else if (value instanceof Array) {
        var items = new ActionList();
        for (var i = 0; i < value.length; i++) psPut(items, null, value[i], true);
        method = 'putList'; args.push(items);
    } else if (value && typeof value === 'object') {
        if (value.$type === 'unit') { method = 'putUnitDouble'; args.push(psID(value.unit), value.value); }
        else if (value.$type === 'enum') { method = 'putEnumerated'; args.push(psID(value['enum']), psID(value.value)); }
        else if (value.$type === 'reference') { method = 'putReference'; args.push(psReference(value.items)); }
        else if (value.$type === 'class') { method = 'putClass'; args.push(psID(value.value)); }
        else if (value.$type === 'alias') { method = 'putPath'; args.push(new File(value.path)); }
        else if (value.$type === 'largeInteger') { method = 'putLargeInteger'; args.push(value.value); }
        else if (value.$type === 'double') { method = 'putDouble'; args.push(value.value); }
        else if (value.$type === 'raw') {
            var raw = ''; for (var r = 0; r < value.hex.length; r += 2) raw += String.fromCharCode(parseInt(value.hex.substr(r, 2), 16));
            method = 'putData'; args.push(raw);
        } else {
            var cls = value._obj || value['class'];
            if (!cls) throw new Error('Descriptor objects require _obj or $type=object with class and value');
            method = 'putObject'; args.push(psID(cls), psDescriptor(value.$type === 'object' ? value.value : value));
        }
    } else throw new Error('Null/undefined are not ActionDescriptor values');
    // ExtendScript native methods do not consistently implement Function.apply.
    if (args.length === 1) container[method](args[0]);
    else if (args.length === 2) container[method](args[0], args[1]);
    else if (args.length === 3) container[method](args[0], args[1], args[2]);
    else throw new Error('Descriptor argument mismatch');
}
function psDescriptor(values) {
    var desc = new ActionDescriptor();
    for (var key in values) if (values.hasOwnProperty(key) && key !== '_obj') psPut(desc, key, values[key], false);
    return desc;
}
function psReadReference(ref) {
    var items = [], count = 0;
    while (ref && count++ < 32) {
        var item = { 'class': psName(ref.getDesiredClass()) }, form = ref.getForm();
        if (form === ReferenceFormType.IDENTIFIER) { item.form = 'identifier'; item.value = ref.getIdentifier(); }
        else if (form === ReferenceFormType.INDEX) { item.form = 'index'; item.value = ref.getIndex(); }
        else if (form === ReferenceFormType.NAME) { item.form = 'name'; item.value = ref.getName(); }
        else if (form === ReferenceFormType.OFFSET) { item.form = 'offset'; item.value = ref.getOffset(); }
        else if (form === ReferenceFormType.PROPERTY) { item.form = 'property'; item.value = psName(ref.getProperty()); }
        else if (form === ReferenceFormType.ENUMERATED) { item.form = 'enumerated'; item['enum'] = psName(ref.getEnumeratedType()); item.value = psName(ref.getEnumeratedValue()); }
        else item.form = 'class';
        items.push(item);
        try { ref = ref.getContainer(); ref.getForm(); } catch (e) { break; }
    }
    return { $type: 'reference', items: items };
}
function psReadValue(container, key, depth) {
    var t = container.getType(key);
    if (t === DescValueType.BOOLEANTYPE) return container.getBoolean(key);
    if (t === DescValueType.STRINGTYPE) return container.getString(key);
    if (t === DescValueType.INTEGERTYPE) return container.getInteger(key);
    if (t === DescValueType.DOUBLETYPE) return { $type: 'double', value: container.getDouble(key) };
    if (t === DescValueType.LARGEINTEGERTYPE) return { $type: 'largeInteger', value: container.getLargeInteger(key) };
    if (t === DescValueType.UNITDOUBLE) return { $type: 'unit', unit: psName(container.getUnitDoubleType(key)), value: container.getUnitDoubleValue(key) };
    if (t === DescValueType.ENUMERATEDTYPE) return { $type: 'enum', 'enum': psName(container.getEnumerationType(key)), value: psName(container.getEnumerationValue(key)) };
    if (t === DescValueType.CLASSTYPE) return { $type: 'class', value: psName(container.getClass(key)) };
    if (t === DescValueType.ALIASTYPE) return { $type: 'alias', path: container.getPath(key).fsName };
    if (t === DescValueType.REFERENCETYPE) return psReadReference(container.getReference(key));
    if (depth > 16) return { $truncated: true };
    if (t === DescValueType.OBJECTTYPE) {
        return { $type: 'object', 'class': psName(container.getObjectType(key)), value: psReadDescriptor(container.getObjectValue(key), depth + 1) };
    }
    if (t === DescValueType.LISTTYPE) {
        var values = [], list = container.getList(key);
        for (var i = 0; i < list.count; i++) values.push(psReadValue(list, i, depth + 1));
        return values;
    }
    if (t === DescValueType.RAWTYPE) {
        var raw = container.getData(key), hex = '';
        if (raw.length > 32768) return { $type: 'raw', bytes: raw.length, $truncated: true };
        for (var k = 0; k < raw.length; k++) hex += ('0' + raw.charCodeAt(k).toString(16)).slice(-2);
        return { $type: 'raw', hex: hex };
    }
    return { $unsupported_type: String(t) };
}
function psReadDescriptor(desc, depth) {
    var result = {}; depth = depth || 0;
    for (var i = 0; i < desc.count; i++) {
        var key = desc.getKey(i);
        try { result[psName(key)] = psReadValue(desc, key, depth); } catch (e) { result[psName(key)] = { $unavailable: e.message }; }
    }
    return result;
}
function psNativeGet(target, layerId, property) {
    var ref = new ActionReference();
    if (property) ref.putProperty(psID('property'), psID(property));
    if (target === 'layer') ref.putIdentifier(psID('layer'), layerId);
    else ref.putEnumerated(psID(target), psID('ordinal'), psID('targetEnum'));
    return executeActionGet(ref);
}
function psFindLayer(doc, id) {
    function visit(layers) {
        for (var i = 0; i < layers.length; i++) {
            if (layers[i].id === id) return layers[i];
            if (layers[i].typename === 'LayerSet') { var found = visit(layers[i].layers); if (found) return found; }
        }
        return null;
    }
    var layer = visit(doc.layers);
    if (!layer) throw new Error('layer_not_found: ' + id);
    return layer;
}
function psBounds(layer) {
    var b = layer.bounds; return [b[0].as('px'), b[1].as('px'), b[2].as('px'), b[3].as('px')];
}
function psLayerInfo(layer, deep, counter) {
    counter = counter || { count: 0 };
    if (counter.count++ >= 4000) return { truncated: true };
    var result = { id: layer.id, name: layer.name, type: layer.typename, visible: layer.visible, opacity: layer.opacity, blend_mode: String(layer.blendMode), locked: layer.allLocked };
    try { result.bounds_px = psBounds(layer); } catch (e) {}
    if (layer.typename === 'LayerSet') {
        if (deep) { result.children = []; for (var i = 0; i < layer.layers.length; i++) result.children.push(psLayerInfo(layer.layers[i], true, counter)); }
    } else {
        result.kind = String(layer.kind);
        if (layer.kind === LayerKind.TEXT) {
            var t = layer.textItem;
            result.text = { contents: t.contents, font: t.font, size_pt: t.size.as('pt'), kind: String(t.kind), position_px: [t.position[0].as('px'), t.position[1].as('px')], justification: String(t.justification) };
            try { result.text.color_rgb = [t.color.rgb.red, t.color.rgb.green, t.color.rgb.blue]; } catch (e) {}
        }
    }
    try {
        var nativeDesc = psNativeGet('layer', layer.id);
        result.has_pixel_mask = nativeDesc.hasKey(psID('hasUserMask')) && nativeDesc.getBoolean(psID('hasUserMask'));
        result.has_vector_mask = nativeDesc.hasKey(psID('hasVectorMask')) && nativeDesc.getBoolean(psID('hasVectorMask'));
        result.has_effects = nativeDesc.hasKey(psID('layerEffects'));
        result.smart_filter_count = 0;
        if (nativeDesc.hasKey(psID('smartObjectMore'))) {
            var smartMore = nativeDesc.getObjectValue(psID('smartObjectMore'));
            if (smartMore.hasKey(psID('filterFX'))) {
                var smartFilters = smartMore.getObjectValue(psID('filterFX'));
                if (smartFilters.hasKey(psID('filterFXList'))) result.smart_filter_count = smartFilters.getList(psID('filterFXList')).count;
            }
        }
    } catch (e) { result.descriptor_unavailable = e.message; }
    return result;
}
function psDocumentInfo(doc, deep) {
    var r = { id: doc.id, name: doc.name, width_px: doc.width.as('px'), height_px: doc.height.as('px'), resolution_ppi: doc.resolution, mode: String(doc.mode), bit_depth: String(doc.bitsPerChannel), saved: doc.saved, active_layer_id: doc.activeLayer.id };
    try { r.path = doc.fullName.fsName; } catch (e) { r.path = null; }
    try { r.color_profile = doc.colorProfileName; } catch (e) { r.color_profile = null; }
    try { var b = doc.selection.bounds; r.selection_bounds_px = [b[0].as('px'), b[1].as('px'), b[2].as('px'), b[3].as('px')]; } catch (e) { r.selection_bounds_px = null; }
    if (deep) {
        r.layers = []; var counter = { count: 0 };
        for (var i = 0; i < doc.layers.length; i++) r.layers.push(psLayerInfo(doc.layers[i], true, counter));
        r.layers_truncated = counter.count > 4000;
        r.guides = []; for (var g = 0; g < doc.guides.length; g++) r.guides.push({ direction: String(doc.guides[g].direction), position_px: doc.guides[g].coordinate.as('px') });
        r.paths = []; for (var p = 0; p < doc.pathItems.length; p++) r.paths.push({ name: doc.pathItems[p].name, kind: String(doc.pathItems[p].kind), subpaths: doc.pathItems[p].subPathItems.length });
        r.channels = []; for (var c = 0; c < doc.channels.length; c++) r.channels.push({ name: doc.channels[c].name, kind: String(doc.channels[c].kind) });
    }
    return r;
}
function psColor(rgb) { var color = new SolidColor(); color.rgb.red = rgb[0]; color.rgb.green = rgb[1]; color.rgb.blue = rgb[2]; return color; }
function psSelectLayer(doc, id) {
    var layer = psFindLayer(doc, id);
    // The DOM setter can reveal a hidden layer before makeVisible=false runs.
    // Select exactly one ID directly and preserve its visibility.
    executeAction(psID('select'), psDescriptor({ 'null': { $type: 'reference', items: [{ form: 'identifier', 'class': 'layer', value: id }] }, makeVisible: false }), DialogModes.NO);
    return layer;
}
function psTextStyle(layer, args) {
    if (layer.typename !== 'ArtLayer' || layer.kind !== LayerKind.TEXT) throw new Error('text_layer_required');
    var t = layer.textItem;
    if (args.font !== undefined) {
        var found = false; for (var f = 0; f < app.fonts.length; f++) if (app.fonts[f].postScriptName === args.font) { found = true; break; }
        if (!found) throw new Error('font_not_found: use an installed PostScript font name');
        t.font = args.font;
    }
    if (args.text !== undefined) t.contents = args.text.replace(/\r?\n/g, '\r');
    if (args.box_px) { t.kind = TextType.PARAGRAPHTEXT; t.width = UnitValue(args.box_px[0], 'px'); t.height = UnitValue(args.box_px[1], 'px'); }
    if (args.size_pt !== undefined) t.size = UnitValue(args.size_pt, 'pt');
    if (args.color_rgb) t.color = psColor(args.color_rgb);
    if (args.position_px) t.position = [UnitValue(args.position_px[0], 'px'), UnitValue(args.position_px[1], 'px')];
    if (args.tracking !== undefined) t.tracking = args.tracking;
    if (args.leading_pt !== undefined) { t.useAutoLeading = false; t.leading = UnitValue(args.leading_pt, 'pt'); }
    if (args.justification) t.justification = Justification[args.justification];
    if (args.faux_bold !== undefined) t.fauxBold = args.faux_bold;
    if (args.faux_italic !== undefined) t.fauxItalic = args.faux_italic;
    if (args.name) layer.name = args.name;
    return psLayerInfo(layer, false);
}
function psDispatch(q, doc) {
    var layer, result, i;
    if (q.command.indexOf('ai_') === 0) return psImageEdit(q, doc);
    if (q.command === 'runtime') return { name: app.name, version: app.version, path: app.path.fsName, locale: app.locale, documents: app.documents.length };
    if (q.command === 'inspect') return psDocumentInfo(doc, true);
    if (q.command === 'descriptor') return psReadDescriptor(psNativeGet(q.target, q.layer_id, q.property));
    if (q.command === 'select_layer') { layer = psSelectLayer(doc, q.layer_id); return psLayerInfo(layer, true); }
    if (q.command === 'layer_properties') {
        layer = psFindLayer(doc, q.layer_id);
        if (q.locked === false) layer.allLocked = false;
        if (q.name !== undefined) layer.name = q.name;
        if (q.visible !== undefined) layer.visible = q.visible;
        if (q.opacity !== undefined) layer.opacity = q.opacity;
        if (q.fill_opacity !== undefined) layer.fillOpacity = q.fill_opacity;
        if (q.blend_mode !== undefined) layer.blendMode = BlendMode[q.blend_mode];
        if (q.locked === true) layer.allLocked = true;
        return psLayerInfo(layer, false);
    }
    if (q.command === 'transform') {
        layer = psSelectLayer(doc, q.layer_id);
        if (q.scale_percent) layer.resize(q.scale_percent[0], q.scale_percent[1], AnchorPosition.MIDDLECENTER);
        if (q.rotation_deg !== undefined) layer.rotate(q.rotation_deg, AnchorPosition.MIDDLECENTER);
        if (q.position_px) { var b = psBounds(layer); layer.translate(UnitValue(q.position_px[0] - b[0], 'px'), UnitValue(q.position_px[1] - b[1], 'px')); }
        if (q.translate_px) layer.translate(UnitValue(q.translate_px[0], 'px'), UnitValue(q.translate_px[1], 'px'));
        return psLayerInfo(layer, false);
    }
    if (q.command === 'group') {
        var originals = []; for (i = 0; i < q.layer_ids.length; i++) originals.push(psFindLayer(doc, q.layer_ids[i]));
        var group = doc.layerSets.add(); group.name = q.name;
        for (i = 0; i < originals.length; i++) originals[i].move(group, ElementPlacement.INSIDE);
        // Explicit input is top-to-bottom, whereas moving INSIDE prepends.
        for (i = originals.length - 1; i >= 0; i--) originals[i].move(group, ElementPlacement.INSIDE);
        doc.activeLayer = group;
        return psLayerInfo(group, true);
    }
    if (q.command === 'move_layer') {
        layer = psFindLayer(doc, q.layer_id); var destination = psFindLayer(doc, q.destination_layer_id);
        layer.move(destination, ElementPlacement[q.placement]); return psLayerInfo(layer, false);
    }
    if (q.command === 'duplicate_document') { var copy = doc.duplicate(q.name, false); return psDocumentInfo(copy, true); }
    if (q.command === 'text_create') { layer = doc.artLayers.add(); layer.kind = LayerKind.TEXT; return psTextStyle(layer, q); }
    if (q.command === 'text_edit') { layer = psSelectLayer(doc, q.layer_id); return psTextStyle(layer, q); }
    if (q.command === 'polygon') {
        doc.selection.select(q.points, SelectionType[q.mode || 'REPLACE'], q.feather_px || 0, q.anti_alias !== false);
        return psDocumentInfo(doc, false);
    }
    if (q.command === 'path_create') {
        var parts = [];
        for (i = 0; i < q.subpaths.length; i++) {
            var source = q.subpaths[i], sub = new SubPathInfo(); sub.closed = source.closed !== false; sub.operation = ShapeOperation.SHAPEADD;
            var points = [];
            for (var p = 0; p < source.points.length; p++) {
                var input = source.points[p], point = new PathPointInfo();
                // PathPointInfo setters consume points even when rulerUnits is PIXELS.
                // Photoshop's getters then return ruler units. Normalize explicit px.
                var factor = 72 / doc.resolution, left = input.left || input.anchor, right = input.right || input.anchor;
                point.anchor = [input.anchor[0] * factor, input.anchor[1] * factor];
                point.leftDirection = [left[0] * factor, left[1] * factor];
                point.rightDirection = [right[0] * factor, right[1] * factor];
                point.kind = input.smooth ? PointKind.SMOOTHPOINT : PointKind.CORNERPOINT; points.push(point);
            }
            sub.entireSubPath = points; parts.push(sub);
        }
        for (i = 0; i < doc.pathItems.length; i++) if (doc.pathItems[i].name === q.name) throw new Error('path_name_exists: choose a unique name');
        var pathItem = doc.pathItems.add(q.name, parts); return { name: pathItem.name, subpaths: pathItem.subPathItems.length };
    }
    if (q.command === 'path_selection') { doc.pathItems.getByName(q.name).makeSelection(q.feather_px || 0, q.anti_alias !== false, SelectionType[q.mode || 'REPLACE']); return psDocumentInfo(doc, false); }
    if (q.command === 'path_stroke') {
        layer = psSelectLayer(doc, q.layer_id);
        if (q.new_layer !== false) { layer = doc.artLayers.add(); layer.name = q.name || 'Path stroke'; }
        var oldForeground = app.foregroundColor;
        try { if (q.color_rgb) app.foregroundColor = psColor(q.color_rgb); doc.pathItems.getByName(q.path_name).strokePath(ToolType.BRUSH, q.simulate_pressure === true); }
        finally { app.foregroundColor = oldForeground; }
        return psLayerInfo(layer, false);
    }
    if (q.command === 'shape') {
        var b = q.bounds_px, shape = { _obj: q.shape === 'ellipse' ? 'char:Elps' : 'char:Rctn', 'char:Top ': { $type: 'unit', unit: 'char:#Pxl', value: b[1] }, 'char:Left': { $type: 'unit', unit: 'char:#Pxl', value: b[0] }, 'char:Btom': { $type: 'unit', unit: 'char:#Pxl', value: b[3] }, 'char:Rght': { $type: 'unit', unit: 'char:#Pxl', value: b[2] } };
        if (q.shape === 'roundedRectangle') shape['char:Rds '] = { $type: 'unit', unit: 'char:#Pxl', value: q.radius_px || 12 };
        executeAction(psID('make'), psDescriptor({ 'null': { $type: 'reference', items: [{ form: 'class', 'class': 'contentLayer' }] }, using: { _obj: 'contentLayer', type: { _obj: 'solidColorLayer', color: { _obj: 'RGBColor', red: q.color_rgb[0], green: q.color_rgb[1], blue: q.color_rgb[2] } }, shape: shape } }), DialogModes.NO);
        layer = doc.activeLayer; layer.name = q.name; return psLayerInfo(layer, false);
    }
    if (q.command === 'curves') {
        var adjustments = [];
        for (i = 0; i < q.channels.length; i++) {
            var channel = q.channels[i], curve = [];
            for (var c = 0; c < channel.points.length; c++) curve.push({ _obj: 'paint', horizontal: channel.points[c][0], vertical: channel.points[c][1] });
            adjustments.push({ _obj: 'curvesAdjustment', channel: { $type: 'reference', items: [{ form: 'enumerated', 'class': 'channel', 'enum': 'channel', value: channel.channel }] }, curve: curve });
        }
        executeAction(psID('make'), psDescriptor({ 'null': { $type: 'reference', items: [{ form: 'class', 'class': 'adjustmentLayer' }] }, using: { _obj: 'adjustmentLayer', name: q.name, type: { _obj: 'curves', presetKind: { $type: 'enum', 'enum': 'presetKindType', value: 'presetKindCustom' }, adjustment: adjustments } } }), DialogModes.NO);
        return psLayerInfo(doc.activeLayer, false);
    }
    if (q.command === 'smart_filter') {
        layer = psSelectLayer(doc, q.layer_id);
        var sourceId = layer.id, sourceVisibility = layer.visible;
        if (q.duplicate_source !== false) { layer = layer.duplicate(); doc.activeLayer = layer; layer.name = q.name || 'Smart filter copy'; }
        if (layer.typename !== 'ArtLayer' || layer.kind !== LayerKind.SMARTOBJECT) {
            executeAction(psID('newPlacedLayer'), new ActionDescriptor(), DialogModes.NO);
            layer = doc.activeLayer;
        }
        var filter = {}, event = q.filter;
        if (event === 'gaussianBlur' || event === 'highPass') filter.radius = { $type: 'unit', unit: 'pixelsUnit', value: q.radius_px };
        else if (event === 'unsharpMask') { filter.amount = { $type: 'unit', unit: 'percentUnit', value: q.amount_percent }; filter.radius = { $type: 'unit', unit: 'pixelsUnit', value: q.radius_px }; filter.threshold = q.threshold || 0; }
        else if (event === 'motionBlur') { filter.angle = q.angle_deg || 0; filter.distance = { $type: 'unit', unit: 'pixelsUnit', value: q.distance_px }; }
        else throw new Error('Unsupported smart filter');
        executeAction(psID(event), psDescriptor(filter), DialogModes.NO);
        layer.visible = sourceVisibility;
        var filteredInfo = psLayerInfo(layer, false);
        if (!filteredInfo.smart_filter_count) throw new Error('smart_filter_verification_failed: no native editable filter was found');
        return { source_layer_id: sourceId, filtered_layer: filteredInfo, native_descriptor: psReadDescriptor(psNativeGet('layer', layer.id)) };
    }
    if (q.command === 'frequency_separation') {
        if (doc.mode !== DocumentMode.RGB || (doc.bitsPerChannel !== BitsPerChannelType.EIGHT && doc.bitsPerChannel !== BitsPerChannelType.SIXTEEN)) throw new Error('frequency_separation_requires_RGB_8_or_16_bit');
        layer = psFindLayer(doc, q.layer_id);
        if (layer.typename !== 'ArtLayer') throw new Error('Choose one raster or Smart Object source layer');
        var sourceLayerId = layer.id, fsGroup = doc.layerSets.add(); fsGroup.name = q.name || 'Frequency Separation'; fsGroup.blendMode = BlendMode.NORMAL;
        var lowLayer = layer.duplicate(fsGroup, ElementPlacement.INSIDE); lowLayer.name = 'Low - tone and color'; lowLayer.visible = true; lowLayer.opacity = 100; lowLayer.blendMode = BlendMode.NORMAL;
        if (lowLayer.kind !== LayerKind.NORMAL) lowLayer.rasterize(RasterizeType.ENTIRELAYER);
        doc.activeLayer = lowLayer; doc.activeChannels = doc.componentChannels; lowLayer.applyGaussianBlur(q.radius_px);
        var highLayer = layer.duplicate(fsGroup, ElementPlacement.INSIDE); highLayer.name = 'High - texture'; highLayer.visible = true; highLayer.opacity = 100; highLayer.blendMode = BlendMode.NORMAL;
        if (highLayer.kind !== LayerKind.NORMAL) highLayer.rasterize(RasterizeType.ENTIRELAYER);
        doc.activeLayer = highLayer;
        var sixteen = doc.bitsPerChannel === BitsPerChannelType.SIXTEEN;
        executeAction(psID('applyImageEvent'), psDescriptor({ 'with': { _obj: 'calculation', to: { $type: 'reference', items: [{ form: 'enumerated', 'class': 'channel', 'enum': 'channel', value: 'RGB' }, { form: 'identifier', 'class': 'layer', value: lowLayer.id }] }, calculation: { $type: 'enum', 'enum': 'calculationType', value: sixteen ? 'add' : 'subtract' }, scale: { $type: 'double', value: 2 }, offset: sixteen ? 0 : 128, invert: sixteen } }), DialogModes.NO);
        highLayer.blendMode = BlendMode.LINEARLIGHT;
        return { source_layer_id: sourceLayerId, bit_depth: String(doc.bitsPerChannel), method: sixteen ? 'invert-low + add / scale 2 / offset 0' : 'subtract-low / scale 2 / offset 128', group: psLayerInfo(fsGroup, true), low_layer_id: lowLayer.id, high_layer_id: highLayer.id, note: 'Prepared editable tone/texture layers only; localized retouching and visual review are still required.' };
    }
    if (q.command === 'portrait_setup') {
        var portraitGroup, frequencyResult = null;
        if (q.skin_smoothing !== false) {
            frequencyResult = psDispatch({ command: 'frequency_separation', layer_id: q.layer_id, radius_px: q.radius_px, name: 'Portrait - editable setup' }, doc);
            portraitGroup = psFindLayer(doc, frequencyResult.group.id);
        } else { portraitGroup = doc.layerSets.add(); portraitGroup.name = 'Portrait - tone setup'; }
        var curveResult = psDispatch({ command: 'curves', name: 'Tone - optional', channels: [{ channel: 'composite', points: [[0, 0], [64, 60], [128, 132], [192, 198], [255, 255]] }] }, doc);
        var portraitCurve = psFindLayer(doc, curveResult.id);
        if (portraitCurve.parent.typename !== 'LayerSet' || portraitCurve.parent.id !== portraitGroup.id) portraitCurve.move(portraitGroup, ElementPlacement.INSIDE);
        return { group: psLayerInfo(portraitGroup, true), frequency: frequencyResult, source_layer_id: q.layer_id, note: 'Editable preparation and an optional tonal preset. No automatic blemish removal or selective skin smoothing has been performed.' };
    }
    if (q.command === 'dodge_burn_setup') {
        var selectionBackup = null;
        try {
            try { doc.selection.bounds; selectionBackup = doc.channels.add(); selectionBackup.name = '__PSMCP_SELECTION_TEMP__'; doc.selection.store(selectionBackup); } catch (e) {}
            doc.activeChannels = doc.componentChannels;
            var dbLayer = doc.artLayers.add(); dbLayer.name = 'Dodge and Burn - neutral gray';
            doc.selection.selectAll();
            executeAction(psID('fill'), psDescriptor({ using: { $type: 'enum', 'enum': 'fillContents', value: 'gray' }, opacity: { $type: 'unit', unit: 'percentUnit', value: 100 }, mode: { $type: 'enum', 'enum': 'blendMode', value: 'normal' } }), DialogModes.NO);
            doc.selection.deselect(); dbLayer.blendMode = q.blend_mode === 'soft_light' ? BlendMode.SOFTLIGHT : BlendMode.OVERLAY;
            return psLayerInfo(dbLayer, false);
        } finally { if (selectionBackup) { doc.selection.load(selectionBackup); selectionBackup.remove(); } }
    }
    if (q.command === 'target_component') {
        layer = psSelectLayer(doc, q.layer_id);
        if (q.component === 'pixels') doc.activeChannels = doc.componentChannels;
        else executeAction(psID('select'), psDescriptor({ 'null': { $type: 'reference', items: [{ form: 'enumerated', 'class': 'channel', 'enum': 'channel', value: 'mask' }] }, makeVisible: false }), DialogModes.NO);
        return { layer_id: layer.id, component: q.component };
    }
    if (q.command === 'mask_properties') {
        psSelectLayer(doc, q.layer_id);
        var nativeLayer = psNativeGet('layer', q.layer_id);
        if (!nativeLayer.hasKey(psID('hasUserMask')) || !nativeLayer.getBoolean(psID('hasUserMask'))) throw new Error('pixel_mask_required');
        var properties = { _obj: 'layer' };
        if (q.density_percent !== undefined) properties.userMaskDensity = { $type: 'unit', unit: 'percentUnit', value: q.density_percent };
        if (q.feather_px !== undefined) properties.userMaskFeather = { $type: 'unit', unit: 'pixelsUnit', value: q.feather_px };
        if (q.enabled !== undefined) properties.userMaskEnabled = q.enabled;
        if (q.linked !== undefined) properties.userMaskLinked = q.linked;
        executeAction(psID('set'), psDescriptor({ 'null': { $type: 'reference', items: [{ form: 'identifier', 'class': 'layer', value: q.layer_id }] }, to: properties }), DialogModes.NO);
        return psReadDescriptor(psNativeGet('layer', q.layer_id));
    }
    if (q.command === 'guides') {
        if (q.replace_existing) while (doc.guides.length) doc.guides[0].remove();
        for (i = 0; i < q.guides.length; i++) doc.guides.add(Direction[q.guides[i].direction], UnitValue(q.guides[i].position_px, 'px'));
        return psDocumentInfo(doc, true);
    }
    if (q.command === 'actions') {
        if (q.layer_id) psSelectLayer(doc, q.layer_id);
        var results = [];
        for (i = 0; i < q.actions.length; i++) {
            var action = q.actions[i];
            try { results.push(psReadDescriptor(executeAction(psID(action.event), psDescriptor(action.descriptor || {}), DialogModes.NO))); }
            catch (e) { throw new Error('action_index=' + i + '; event=' + action.event + '; ' + e.message); }
        }
        return { results: results, document: psDocumentInfo(doc, false) };
    }
    if (q.command === 'preview' || q.command === 'export' || q.command === 'analyze') {
        var duplicate = null, original = app.activeDocument;
        try {
            if (q.bounds_px && (q.bounds_px[0] < 0 || q.bounds_px[1] < 0 || q.bounds_px[2] > doc.width.as('px') || q.bounds_px[3] > doc.height.as('px'))) throw new Error('preview_region_outside_document: use bounds within the source canvas');
            duplicate = doc.duplicate('__PSMCP_TEMP_' + new Date().getTime(), q.command !== 'export' || q.format !== 'PSD');
            if (q.bounds_px) duplicate.crop([UnitValue(q.bounds_px[0], 'px'), UnitValue(q.bounds_px[1], 'px'), UnitValue(q.bounds_px[2], 'px'), UnitValue(q.bounds_px[3], 'px')]);
            if (q.command === 'analyze') {
                duplicate.flatten();
                if (duplicate.mode !== DocumentMode.RGB) duplicate.changeMode(ChangeMode.RGB);
                duplicate.bitsPerChannel = BitsPerChannelType.EIGHT;
                var histogram = duplicate.histogram, total = 0;
                for (i = 0; i < histogram.length; i++) total += histogram[i];
                return { histogram: histogram, counted_pixels: total, black_bin_pixels: histogram[0], white_bin_pixels: histogram[255], black_bin_percent: total ? histogram[0] * 100 / total : null, white_bin_percent: total ? histogram[255] * 100 / total : null, bounds_px: q.bounds_px || [0, 0, doc.width.as('px'), doc.height.as('px')], note: 'Composite histogram on a flattened RGB 8-bit duplicate; clipping is a measurement, not a quality verdict.' };
            }
            var warnings = [];
            if (q.command === 'preview' || q.convert_to_srgb) {
                if (duplicate.mode !== DocumentMode.RGB) duplicate.changeMode(ChangeMode.RGB);
                duplicate.bitsPerChannel = BitsPerChannelType.EIGHT;
                try { duplicate.convertProfile('sRGB IEC61966-2.1', Intent.RELATIVECOLORIMETRIC, true, false); } catch (e) { warnings.push('sRGB conversion: ' + e.message); }
            }
            if (q.command === 'preview') {
                var w = duplicate.width.as('px'), h = duplicate.height.as('px'), scale = Math.min(1, q.max_dimension_px / Math.max(w, h));
                if (scale < 1) duplicate.resizeImage(UnitValue(Math.max(1, Math.round(w * scale)), 'px'), UnitValue(Math.max(1, Math.round(h * scale)), 'px'), duplicate.resolution, ResampleMethod.BICUBICSHARPER);
            }
            var options, file = new File(q.path), format = q.format || 'PNG';
            if (format === 'PSD') { options = new PhotoshopSaveOptions(); options.layers = true; options.embedColorProfile = true; options.alphaChannels = true; }
            else if (format === 'PNG') { options = new PNGSaveOptions(); options.interlaced = false; }
            else if (format === 'JPEG') { duplicate.flatten(); options = new JPEGSaveOptions(); options.quality = q.quality === undefined ? 10 : q.quality; options.embedColorProfile = true; options.formatOptions = FormatOptions.STANDARDBASELINE; }
            else if (format === 'TIFF') { options = new TiffSaveOptions(); options.layers = true; options.embedColorProfile = true; options.imageCompression = TIFFEncoding.TIFFLZW; }
            else throw new Error('Unsupported format');
            duplicate.saveAs(file, options, true, Extension.LOWERCASE);
            return { width_px: duplicate.width.as('px'), height_px: duplicate.height.as('px'), source_document_id: doc.id, source_bounds_px: q.bounds_px || [0, 0, doc.width.as('px'), doc.height.as('px')], profile: duplicate.colorProfileName, warnings: warnings };
        } finally {
            if (duplicate) duplicate.close(SaveOptions.DONOTSAVECHANGES);
            try { app.activeDocument = original; } catch (e) {}
        }
    }
    throw new Error('Unknown command: ' + q.command);
}
