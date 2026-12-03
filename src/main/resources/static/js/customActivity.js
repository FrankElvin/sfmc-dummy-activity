var connection = new Postmonger.Session();
var payload = {};
var schemaFields = [];
var journeyMeta = {};
var mobileNumberBinding = ""; // {{Event.xxx."fieldName"}} expression from journey defaults
var tokens = {};
var endpoints = {};
var sampleRequested = false;
var flattenerNodes = {};   // activity key -> name of every JSON Flattener node in the journey
var activityName = ""; // Name assigned to this activity instance on the journey canvas

// State Tracking
var currentStep = 1;
var selectedChannel = "";
var lastFocusedElement = null; // To know where to insert {{Field}}

// --- POSTMONGER LISTENERS ---

connection.on('requestedSchema', function(data) {
    if (data.schema) schemaFields = data.schema;
    renderFields(schemaFields);
    if (currentStep === 2) validateStep2();
    callSample();
});

connection.on('requestedTokens', function(data) {
    tokens = data || {};
    callSample();
});

connection.on('requestedEndpoints', function(data) {
    endpoints = data || {};
    callSample();
});

connection.on('requestedInteraction', function(interaction) {
    console.log('requestedInteraction full payload:', JSON.stringify(interaction, null, 2));
    journeyMeta.journeyName = interaction.name;
    journeyMeta.journeyVersion = interaction.version;
    journeyMeta.journeyKey = interaction.key;

    flattenerNodes = {};
    $.each(interaction.activities || [], function(i, a) {
        var inArgs = ((a.arguments || {}).execute || {}).inArguments || [];
        var isFlattener = inArgs.some(function(x) { return x && x.mappings !== undefined && x.resultsDeKey !== undefined; });
        if (isFlattener) flattenerNodes[a.key] = a.name || a.key;
    });
    renderFields(schemaFields);
    if (currentStep === 2) validateStep2();

    var defaults = interaction.defaults;
    if (defaults && defaults.mobileNumber && defaults.mobileNumber.length > 0) {
        mobileNumberBinding = defaults.mobileNumber[0];
    } else {
        mobileNumberBinding = "";
    }

    renderMobilePhoneInfo();
});

connection.on('initActivity', function(data) {
    if (data) payload = data;
    activityName = (payload.name || "").trim();
    validateActivityName();

    // Parse existing configuration
    var inArgs = [];
    if (payload['arguments'] && payload['arguments'].execute && payload['arguments'].execute.inArguments) {
        inArgs = payload['arguments'].execute.inArguments;
    }
    var config = {};

    // Build config map: each inArgument is { name_, type_, <name>: "<string value>" }
    $.each(inArgs, function(i, arg) {
        config[arg.name_] = arg[arg.name_];
    });

    // 1. Restore Channel
    if (config._channel) {
        selectedChannel = config._channel;
        $('#channel-select').val(selectedChannel);
    }

    // 2. Restore Fields (Decoding [[ ]] back to {{ }})
    if (selectedChannel === 'push') {
        if (config._messageTitleAm) $('#msg-title-am').val(config._messageTitleAm);
        if (config._messageTitleEn) $('#msg-title-en').val(config._messageTitleEn);
        if (config._messageTemplateAm) $('#msg-template-am').val(config._messageTemplateAm);
        if (config._messageTemplateEn) $('#msg-template-en').val(config._messageTemplateEn);
    } else {
        if (config._messageTemplate) $('#msg-template').val(config._messageTemplate);
    }
    if (config._viberMessageTemplate) $('#viber-msg-template').val(config._viberMessageTemplate);

    // 3. Restore Images (Viber only)
    if (selectedChannel === 'viber_sms' && config._images) {
        var imgs = Array.isArray(config._images) ? config._images : JSON.parse(config._images || "[]");
        imgs.forEach(url => addImageRow(url));
    }

    // 4. Restore Buttons (Viber only)
    if (selectedChannel === 'viber_sms' && config._buttons) {
        var btns = Array.isArray(config._buttons) ? config._buttons : JSON.parse(config._buttons || "[]");
        btns.forEach(btn => addButtonRow(btn));
    }

    // If we have a saved channel, skip step 1 and go directly to step 2.
    if (config._channel) {
        goToStep(2);
    } else {
        validateStep1();
    }
});

// Navigation Handler
connection.on('clickedNext', function() {
    if (currentStep === 1) {
        // Validation
        selectedChannel = $('#channel-select').val();
        if (!selectedChannel) {
            connection.trigger('updateButton', { button: 'next', enabled: false });
            return;
        }

        // Move to Step 2
        goToStep(2);
    } else {
        // We are on Step 2 -> Save and Close
        save();
    }
});

connection.on('clickedBack', function() {
    goToStep(1);
});

// --- FUNCTIONS ---

// Event.DEAudience-<eventDefinitionKey>.<column>
function getEventDefinitionKey() {
    for (var i = 0; i < schemaFields.length; i++) {
        var m = /^Event\.([^.]+)\./.exec(schemaFields[i].key || '');
        if (m) return m[1];
    }
    return undefined;
}

// Runs once schema, token and endpoints have all arrived, in whatever order
function callSample() {
    var restHost = endpoints.fuelapiRestHost || endpoints.restHost;
    var eventDefinitionKey = getEventDefinitionKey();
    if (sampleRequested || !tokens.fuel2token || !restHost || !eventDefinitionKey) return;
    sampleRequested = true;

    fetch('backend/sample', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            eventDefinitionKey: eventDefinitionKey,
            token: tokens.fuel2token,
            restHost: restHost
        })
    }).then(function(r) {
        console.log('/backend/sample status:', r.status);
    }).catch(function(err) {
        sampleRequested = false;
        console.error('/backend/sample failed', err);
    });
}

// An inArgument is { name_, type_, <argument name>: "<string value>" }: one substituted attribute per inArgument,
// since Journey Builder does not substitute several in one. name_/type_ carry a trailing underscore so they
// cannot overlap a JSON-originated name; lists (images, buttons) are stored as JSON strings
function buildArgument(key, type, value) {
    var result = {
        "name_": key,
        "type_": type
    };
    result[key] = (typeof value === 'string') ? value : JSON.stringify(value);
    return result;
}

// payload.schema: Journey Builder needs every inArgument declared here, otherwise the activity fails validation
function buildSchema(inArgs) {
    var schemaIn = [];
    $.each(inArgs, function(i, arg) {
        var entry = {};
        entry[arg.name_] = { dataType: 'Text', isNullable: true, direction: 'In', readOnly: false, access: 'Hidden' };
        schemaIn.push(entry);
    });
    return {
        arguments: {
            execute: {
                inArguments: schemaIn,
                outArguments: [{ status: { dataType: 'Text', isNullable: true, direction: 'Out', readOnly: false, access: 'Visible' } }]
            }
        }
    };
}

function goToStep(step) {
    currentStep = step;
    $('.step-container').removeClass('active');
    $('#step' + step).addClass('active');

    if (step === 2) {
        // Disable Done immediately so it cannot be clicked before validateStep2 runs
        connection.trigger('updateButton', { button: 'next', text: 'done', visible: true, enabled: false });
    }

    setTimeout(function() {
        if (step === 1) {
            // UI: Show "Next", Hide "Back"
            connection.trigger('updateButton', { button: 'next', text: 'next', visible: true, enabled: true });
            connection.trigger('updateButton', { button: 'back', visible: false });
        } else {
            // Setup Step 2 UI based on Channel
            setupStep2UI();
            // UI: Show "Done", Show "Back"
            connection.trigger('updateButton', { button: 'back', visible: true });
        }
    }, 100); // 100ms delay gives SFMC time to finish its "loading" animation

    connection.trigger('ready');
}

function validateActivityName() {
    var ok = activityName !== "";
    $('#activity-name-error').toggleClass('hidden', ok);
    return ok;
}

function validateStep1() {
    var nameOk = validateActivityName();
    var val = $('#channel-select').val();
    connection.trigger('updateButton', { button: 'next', text: 'next', visible: true, enabled: nameOk && !!val });
    connection.trigger('updateButton', { button: 'back', visible: false });
}

function getTemplateError(text) {
    // Structural check: strip valid [[word]] tokens, then no [[ or ]] should remain.
    var cleaned = text.replace(/\[\[\w+\]\]/g, '');
    if (/\[\[|\]\]/.test(cleaned)) return 'Message template invalid: Unbalanced brackets';

    // Skip field-name validation until the schema has loaded to avoid false errors on reopen
    if (schemaFields.length > 0) {
        var validNames = [];
        $.each(schemaFields, function(i, field) {
            var name = field.name || field.key;
            if (!name.startsWith('_') && !name.startsWith('Interaction.')) validNames.push(name);
        });

        $.each(getNodeVariables(), function(i, v) { validNames.push(v.name); });

        var re = /\[\[(\w+)\]\]/g, match, unknown = [];
        while ((match = re.exec(text)) !== null) {
            if (validNames.indexOf(match[1]) === -1) unknown.push(match[1]);
        }

        if (unknown.length === 1) {
            return 'Message template invalid: Field ' + unknown[0] + ' not found in input data fields';
        } else if (unknown.length > 1) {
            return 'Message template invalid: Fields ' + unknown.join(', ') + ' not found in input data fields';
        }
    }

    return null;
}

function validateTemplate(textareaId, errorId) {
    var text = $(textareaId).val().trim();
    var error = text ? getTemplateError(text) : null;
    var $err = $(errorId);
    if (error) {
        $err.text(error).removeClass('hidden');
    } else {
        $err.addClass('hidden');
    }
    return text !== '' && !error;
}

function validateStep2() {
    var nameOk = validateActivityName();
    var needsPhone = (selectedChannel === 'sms' || selectedChannel === 'viber_sms');
    var phoneOk = !needsPhone || !!mobileNumberBinding;

    var templateOk = selectedChannel === 'push' || validateTemplate('#msg-template', '#msg-template-error');

    var viberOk = true;
    if (selectedChannel === 'viber_sms') {
        var hasText = $('#viber-msg-template').val().trim() !== '';
        var hasImage = $('.img-input').filter(function() { return $(this).val().trim() !== ''; }).length > 0;
        var hasButton = $('.button-row').length > 0;

        if (hasText) {
            if (!validateTemplate('#viber-msg-template', '#viber-msg-template-error')) viberOk = false;
        } else {
            $('#viber-msg-template-error').addClass('hidden');
        }

        var comboError = null;
        if (!hasText && !hasImage && !hasButton) {
            comboError = 'Please add text, an image, or buttons';
        } else if (hasImage && !hasButton) {
            comboError = 'An image requires at least one button';
        } else if (!hasText && !hasImage && hasButton) {
            comboError = 'Buttons require text or an image';
        }

        var $comboErr = $('#viber-combo-error');
        if (comboError) {
            $comboErr.text(comboError).removeClass('hidden');
            viberOk = false;
        } else {
            $comboErr.addClass('hidden');
        }
    }

    var pushAmTitleOk = selectedChannel !== 'push' || validateTemplate('#msg-title-am', '#msg-title-am-error');
    var pushAmOk = selectedChannel !== 'push' || validateTemplate('#msg-template-am', '#msg-template-am-error');
    var pushEnTitleOk = selectedChannel !== 'push' || validateTemplate('#msg-title-en', '#msg-title-en-error');
    var pushEnOk = selectedChannel !== 'push' || validateTemplate('#msg-template-en', '#msg-template-en-error');

    connection.trigger('updateButton', { button: 'next', text: 'done', visible: true, enabled: nameOk && phoneOk && templateOk && viberOk && pushAmTitleOk && pushAmOk && pushEnTitleOk && pushEnOk });
}

function setupStep2UI() {
    if (selectedChannel === 'push') {
        $('#mobile-phone-info').addClass('hidden');
    } else {
        renderMobilePhoneInfo();
    }

    // Reset Visibility
    $('#group-push-am-title, #group-push-en-title, #group-viber-template, #group-images, #group-buttons, #group-push-am-template, #group-push-en-template').addClass('hidden');
    $('#viber-combo-error').addClass('hidden');
    $('#group-template').removeClass('hidden');
    $('#msg-template-label').html('<abbr class="slds-required" title="required">* </abbr>Message template');

    if (selectedChannel === 'sms') {
        // Just Template
    }
    else if (selectedChannel === 'viber_sms') {
        $('#msg-template-label').html('<abbr class="slds-required" title="required">* </abbr>SMS message template');
        $('#group-viber-template').removeClass('hidden');
        $('#group-images').removeClass('hidden');
        $('#group-buttons').removeClass('hidden');
    }
    else if (selectedChannel === 'push') {
        $('#group-template').addClass('hidden');
        $('#group-push-am-title').removeClass('hidden');
        $('#group-push-am-template').removeClass('hidden');
        $('#group-push-en-title').removeClass('hidden');
        $('#group-push-en-template').removeClass('hidden');
    }

    validateStep2();
}

// --- DYNAMIC WIDGETS ---

function addImageRow(value) {
    var $container = $('#image-list-container');
    if ($container.children().length >= 1) {
        alert("Maximum 1 image allowed.");
        return;
    }
    var id = Date.now();

    var html = `
        <div class="dynamic-item" id="img-row-${id}">
            <div class="remove-btn" onclick="removeItem('#img-row-${id}')">Remove</div>
            <label class="slds-form-element__label">Image URL</label>
            <input type="text" class="slds-input img-input" value="${value}" placeholder="https://..." oninput="updatePreview(this)">
            <img src="${value}" class="img-preview ${value ? '' : 'hidden'}">
        </div>
    `;
    $container.append(html);
}

window.updatePreview = function(input) {
    var url = $(input).val();
    var $img = $(input).siblings('.img-preview');
    if(url) {
        $img.attr('src', url).removeClass('hidden');
    } else {
        $img.addClass('hidden');
    }
    if (currentStep === 2) validateStep2();
};

window.removeItem = function(selector) {
    $(selector).remove();
    if (currentStep === 2) validateStep2();
};

function addButtonRow(data) {
    var $container = $('#button-list-container');
    if ($container.children().length >= 1) {
        alert("Maximum 1 button allowed.");
        return;
    }

    var id = Date.now();
    var title = data.title || "";
    var url = data.url || "";
    var tracked = data.track ? "checked" : "";

    // Note: Title and URL inputs have class 'inject-target' so we can insert variables into them
    var html = `
        <div class="dynamic-item button-row" id="btn-row-${id}">
            <div class="remove-btn" onclick="removeItem('#btn-row-${id}')">Remove</div>

            <div class="slds-form-element">
                <label class="slds-form-element__label">Button Title</label>
                <input type="text" class="slds-input btn-title inject-target" value="${title}">
            </div>

            <div class="slds-form-element slds-m-top_x-small">
                <label class="slds-form-element__label">Button URL</label>
                <input type="text" class="slds-input btn-url inject-target" value="${url}">
            </div>

            <div class="slds-form-element slds-m-top_x-small">
                <label class="slds-checkbox">
                    <input type="checkbox" class="btn-track" ${tracked}>
                    <span class="slds-checkbox__label">
                        <span class="slds-checkbox_faux"></span>
                        <span class="slds-form-element__label">Track Clicks</span>
                    </span>
                </label>
            </div>
        </div>
    `;
    $container.append(html);
}

// --- FIELD INJECTION ---

function renderMobilePhoneInfo() {
    var $box = $('#mobile-phone-info');
    if (!mobileNumberBinding) {
        $box.removeClass('hidden mobile-ok').addClass('mobile-missing');
        $box.html('<strong>Mobile Phone field:</strong> not configured in Journey settings');
    } else {
        // Extract field name from e.g. {{Event.DEAudience-xxx."test_phone_num"}}
        var match = /\."([^"]+)"\}\}$/.exec(mobileNumberBinding);
        var fieldName = match ? match[1] : mobileNumberBinding;
        $box.removeClass('hidden mobile-missing').addClass('mobile-ok');
        $box.html('<strong>Mobile Phone field:</strong> ' + fieldName);
    }
}

// Output variables of upstream JSON Flattener nodes: [{ node, key, name }], key = Interaction.<activityKey>.<name>
function getNodeVariables() {
    var vars = [];
    $.each(schemaFields, function(i, field) {
        var key = field.key || field.name || '';
        var m = /^Interaction\.([^.]+)\.(.+)$/.exec(key);
        // outText1..3 / outNumber1..2 / outDate1 / outFound are the node's generic slots, not JSON fields
        if (m && flattenerNodes[m[1]] !== undefined && !/^out(Text|Number|Date)\d+$|^outFound$/i.test(m[2])) {
            vars.push({ activityKey: m[1], node: flattenerNodes[m[1]], key: key, name: m[2] });
        }
    });
    return vars;
}

// Every [[name]] used in any template, title or button text
function getUsedPlaceholders() {
    var texts = $('#msg-template, #viber-msg-template, #msg-title-am, #msg-title-en, #msg-template-am, #msg-template-en, .btn-title, .btn-url')
        .map(function() { return $(this).val(); }).get().join('\n');
    var used = {};
    var re = /\[\[(\w+)\]\]/g, m;
    while ((m = re.exec(texts)) !== null) used[m[1]] = true;
    return used;
}

function renderFields(fields) {
    var $list = $('#field-list');
    $list.empty();
    if (!fields.length) $list.html("No fields found.");

    $.each(fields, function(i, field) {
        var fieldName = field.name || field.key;
        if (fieldName.startsWith('_') || fieldName.startsWith('Interaction.')) return;

        var $chip = $('<div class="field-chip"></div>').text(fieldName);
        $chip.click(function() {
            insertAtCursor(fieldName);
        });
        $list.append($chip);
    });

    var groups = {};
    var order = [];
    $.each(getNodeVariables(), function(i, v) {
        if (!groups[v.activityKey]) { groups[v.activityKey] = []; order.push(v.activityKey); }
        groups[v.activityKey].push(v);
    });
    $.each(order, function(i, k) {
        $list.append($('<div class="slds-text-heading_small slds-m-top_medium slds-m-bottom_small"></div>')
            .text(flattenerNodes[k] + ' - output variables'));
        $.each(groups[k], function(j, v) {
            $list.append($('<div class="field-chip"></div>').text(v.name).click(function() { insertAtCursor(v.name); }));
        });
    });
}

function insertAtCursor(text) {
    if (!lastFocusedElement) {
        // Default to message template if nothing clicked yet
        lastFocusedElement = $('#msg-template');
    }

    var $input = lastFocusedElement;
    var currentVal = $input.val();
    var start = $input[0].selectionStart || currentVal.length;
    var end = $input[0].selectionEnd || currentVal.length;

    var txtToAdd = "[[" + text + "]]";
    $input.val(currentVal.substring(0, start) + txtToAdd + currentVal.substring(end));
    $input.focus();
}

// --- SAVING ---

function save() {
    var inArgs = [];

    console.log("Saving data. Payload before: ", JSON.stringify(payload, null, 2));

    // 1. Channel
    inArgs.push(buildArgument("_channel", "plain", selectedChannel));

    // 2. Common Fields
    if (selectedChannel === 'push') {
        inArgs.push(buildArgument("_messageTemplateAm", "plain", $('#msg-template-am').val()));
        inArgs.push(buildArgument("_messageTemplateEn", "plain", $('#msg-template-en').val()));
    } else {
        inArgs.push(buildArgument("_messageTemplate", "plain", $('#msg-template').val()));
    }

    // 3. Conditional Fields
    if (selectedChannel === 'push') {
        inArgs.push(buildArgument("_messageTitleAm", "plain", $('#msg-title-am').val()));
        inArgs.push(buildArgument("_messageTitleEn", "plain", $('#msg-title-en').val()));
    }

    if (selectedChannel === 'viber_sms') {
        var rawViberTemplate = $('#viber-msg-template').val();
        inArgs.push(buildArgument("_viberMessageTemplate", "plain", rawViberTemplate));
    }

    if (selectedChannel === 'viber_sms') {
        // Collect Images
        var images = [];
        $('.img-input').each(function() {
            var val = $(this).val();
            if(val) images.push(val);
        });
        inArgs.push(buildArgument("_images", "images", images)); // Backend will receive List<String>

        // Collect Buttons
        var buttons = [];
        $('.button-row').each(function() {
            var $row = $(this);
            buttons.push({
                title: $row.find('.btn-title').val(),
                url: $row.find('.btn-url').val(),
                track: $row.find('.btn-track').is(':checked')
            });
        });
        inArgs.push(buildArgument("_buttons", "buttons", buttons));
    }

    // 4. Schema Mapping (Data Binding)
    // We add entry data schema fields to inArguments so SFMC resolves them if used in {{ }}.
    // Skip _-prefixed fields — those are output parameters from upstream activities and must
    // not be forwarded, otherwise SFMC rejects the activity with an invalid argument error.
    $.each(schemaFields, function(i, field) {
        var name = field.name || field.key;
        if (name.startsWith('_') || name.startsWith('Interaction.')) return;
        inArgs.push(buildArgument(name, "plain", "{{" + field.key + "}}"));
    });

    // 4b. Output variables of JSON Flattener nodes, so [[variable]] in a template resolves per contact.
    // Only variables actually used in a template are sent, to keep the /execute payload small.
    // An entry field of the same name wins.
    var used = getUsedPlaceholders();
    var taken = {};
    $.each(inArgs, function(i, a) { taken[a.name_] = true; });
    $.each(getNodeVariables(), function(i, v) {
        if (taken[v.name] || !used[v.name]) return;
        taken[v.name] = true;
        inArgs.push(buildArgument(v.name, "plain", "{{" + v.key + "}}"));
    });

    // 5. Phone number from journey defaults
    if (mobileNumberBinding) {
        inArgs.push(buildArgument("_phoneNumber", "plain", mobileNumberBinding));
    }

    // 6. Metadata
    inArgs.push(buildArgument("_subscriberId", "plain", "{{Contact.Default.Email::SubscriberID}}"));
    if (journeyMeta.journeyName) inArgs.push(buildArgument("_journeyName", "plain", journeyMeta.journeyName));
    if (journeyMeta.journeyVersion) inArgs.push(buildArgument("_journeyVersion", "plain", journeyMeta.journeyVersion));
    inArgs.push(buildArgument("_activityName", "plain", payload.name || ""));

    // UPDATE PAYLOAD
    if (!payload['arguments']) payload['arguments'] = {};
    if (!payload['arguments'].execute) payload['arguments'].execute = {};

    payload['arguments'].execute.inArguments = inArgs;
    payload['schema'] = buildSchema(inArgs);
    payload['metaData'].isConfigured = true;

    console.log("Saving data. Payload after: ", JSON.stringify(payload, null, 2));

    connection.trigger('updateActivity', payload);
}

// --- INITIALIZATION ---

$(window).ready(function() {
    connection.trigger('ready');
    connection.trigger('requestTokens');
    connection.trigger('requestEndpoints');
    connection.trigger('requestSchema');
    connection.trigger('requestInteraction');

    // Default UI state
    $('#channel-select').change(validateStep1);

    // Track focus for variable injection
    $(document).on('focus', '.inject-target', function() {
        lastFocusedElement = $(this);
    });

    // Live validation for required fields
    $('#msg-template, #viber-msg-template, #msg-title-am, #msg-title-en, #msg-template-am, #msg-template-en').on('input', function() {
        if (currentStep === 2) validateStep2();
    });

    // Add Image Logic
    $('#btn-add-image').click(function() { addImageRow(""); if (currentStep === 2) validateStep2(); });

    // Add Button Logic
    $('#btn-add-button').click(function() { addButtonRow({}); if (currentStep === 2) validateStep2(); });
});
