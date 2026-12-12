# Builds the "Add to Lists" iOS Shortcut (docs/shortcut.md). No key goes in the file: an import
# question asks for the person's key on the phone. Usage:
#   python3 -I tools/make-shortcut.py https://<project-id>.web.app /tmp/unsigned.shortcut
#   shortcuts sign --mode anyone --input /tmp/unsigned.shortcut --output "Add to Lists.shortcut"

import plistlib, uuid, sys
U = lambda: str(uuid.uuid4()).upper()
A, B, C, D, E, F = (U() for _ in range(6))
def tok(s, atts=None):
    return {'Value': {'string': s, 'attachmentsByRange': atts or {}}, 'WFSerializationType': 'WFTextTokenString'}
def out(uid, name): return {'OutputUUID': uid, 'OutputName': name, 'Type': 'ActionOutput'}
def att(uid, name): return {'Value': out(uid, name), 'WFSerializationType': 'WFTextTokenAttachment'}
ORC = '￼'
if len(sys.argv) != 3 or not sys.argv[1].startswith('https://'):
    sys.exit('usage: make-shortcut.py https://<project-id>.web.app <output.shortcut>')
URL = sys.argv[1].rstrip('/') + '/api/v1/capture'
actions = [
  {'WFWorkflowActionIdentifier': 'is.workflow.actions.gettext', 'WFWorkflowActionParameters': {'UUID': A, 'WFTextActionText': ''}},
  {'WFWorkflowActionIdentifier': 'is.workflow.actions.setvariable', 'WFWorkflowActionParameters': {'WFVariableName': 'Key', 'WFInput': att(A, 'Text')}},
  {'WFWorkflowActionIdentifier': 'is.workflow.actions.dictatetext', 'WFWorkflowActionParameters': {'UUID': B, 'WFDictateTextStopListening': 'After Pause'}},
  {'WFWorkflowActionIdentifier': 'is.workflow.actions.downloadurl', 'WFWorkflowActionParameters': {
    'UUID': C, 'WFURL': URL, 'WFHTTPMethod': 'POST', 'ShowHeaders': True, 'WFHTTPBodyType': 'JSON',
    'WFHTTPHeaders': {'Value': {'WFDictionaryFieldValueItems': [
      {'WFItemType': 0, 'WFKey': tok('Authorization'), 'WFValue': tok('Bearer ' + ORC, {'{7, 1}': {'Type': 'Variable', 'VariableName': 'Key'}})},
    ]}, 'WFSerializationType': 'WFDictionaryFieldValue'},
    'WFJSONValues': {'Value': {'WFDictionaryFieldValueItems': [
      {'WFItemType': 0, 'WFKey': tok('text'), 'WFValue': tok(ORC, {'{0, 1}': out(B, 'Dictated Text')})},
      {'WFItemType': 4, 'WFKey': tok('commit'), 'WFValue': {'Value': True, 'WFSerializationType': 'WFNumberSubstitutableState'}},
    ]}, 'WFSerializationType': 'WFDictionaryFieldValue'},
  }},
  {'WFWorkflowActionIdentifier': 'is.workflow.actions.getvalueforkey', 'WFWorkflowActionParameters': {'UUID': D, 'WFInput': att(C, 'Contents of URL'), 'WFDictionaryKey': 'message'}},
  {'WFWorkflowActionIdentifier': 'is.workflow.actions.getvalueforkey', 'WFWorkflowActionParameters': {'UUID': E, 'WFInput': att(C, 'Contents of URL'), 'WFDictionaryKey': 'error'}},
  {'WFWorkflowActionIdentifier': 'is.workflow.actions.gettext', 'WFWorkflowActionParameters': {'UUID': F, 'WFTextActionText': tok(ORC + ORC, {'{0, 1}': out(D, 'Dictionary Value'), '{1, 1}': out(E, 'Dictionary Value')})}},
  {'WFWorkflowActionIdentifier': 'is.workflow.actions.notification', 'WFWorkflowActionParameters': {'WFNotificationActionTitle': 'Lists', 'WFNotificationActionBody': tok(ORC, {'{0, 1}': out(F, 'Text')}), 'WFNotificationActionSound': False}},
]
wf = {
  'WFWorkflowActions': actions,
  'WFWorkflowClientVersion': '2612.0.4',
  'WFWorkflowMinimumClientVersion': 900,
  'WFWorkflowMinimumClientVersionString': '900',
  'WFWorkflowIcon': {'WFWorkflowIconGlyphNumber': 59511, 'WFWorkflowIconStartColor': 4292093695},
  'WFWorkflowImportQuestions': [{'ActionIndex': 0, 'Category': 'Parameter', 'ParameterKey': 'WFTextActionText', 'DefaultValue': '',
    'Text': 'Paste your Family Lists key (it starts with fl_a_).'}],
  'WFWorkflowInputContentItemClasses': [],
  'WFWorkflowTypes': [],
  'WFWorkflowHasShortcutInputVariables': False,
  'WFQuickActionSurfaces': [],
}
plistlib.dump(wf, open(sys.argv[2], 'wb'), fmt=plistlib.FMT_BINARY)
