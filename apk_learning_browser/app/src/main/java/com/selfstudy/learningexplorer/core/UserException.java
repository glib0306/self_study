package com.selfstudy.learningexplorer.core;

/** An error whose message is meant for the student (shown as-is, translated when possible). */
public class UserException extends Exception {
    public UserException(String message) {
        super(message);
    }
}
