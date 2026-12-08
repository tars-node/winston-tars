var assert = require('assert');
var Formatter = require('../lib/formatter');

describe('formatter', function() {
	it('does not mutate metadata while formatting', function() {
		var meta = {pid: 123, lineno: 'file.js:10', detail: 'value'};
		var output = Formatter.Detail()({
			level: 'info',
			message: 'hello',
			meta: meta
		});

		assert.ok(output.indexOf('123|INFO|file.js:10|hello|detail=value') !== -1);
		assert.deepStrictEqual(meta, {pid: 123, lineno: 'file.js:10', detail: 'value'});
	});

	it('supports metadata without a prototype', function() {
		var meta = Object.create(null);
		meta.detail = 'value';

		assert.doesNotThrow(function() {
			Formatter.Simple()({level: 'info', message: 'hello', meta: meta});
		});
	});

	it('keeps pid and lineno metadata in the serialized details', function() {
		var meta = {pid: 123, lineno: '', detail: 'value'};
		var output = Formatter.Simple()({
			level: 'warn',
			message: 'hello',
			meta: meta
		});

		assert.ok(output.indexOf('hello|detail=value') !== -1);
		assert.deepStrictEqual(meta, {pid: 123, lineno: '', detail: 'value'});
	});
});
